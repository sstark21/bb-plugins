// Only the owner answers: every way an agent has in, and the page's and card's routes.
import { describe, expect, test } from "bun:test";
import { harness } from "./harness";

const yes = { answers: [{ choice: 1, comment: "" }] };
const cliAsk = ["ask", "--question", "TEST question?", "--option", "a", "--option", "b", "--recommend", "1"];
const idIn = (stdout: string) => /dec_[0-9a-f]+/.exec(stdout)![0];

describe("an agent cannot answer", () => {
  test("CLI, even for its own question", async () => {
    const h = await harness();
    const { id } = await h.ask();
    const res = await h.cli("thr_child", "answer", id, "1");
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("only the owner answers");
    expect((await h.get(id)).status).toBe("open");
  });

  test("rpc has nothing that writes", async () => {
    const h = await harness();
    expect(Object.keys(h.rpc())).toEqual(["list"]);
  });

  test("a route without a browser Origin, or from another machine", async () => {
    const h = await harness();
    const { id } = await h.ask();
    expect((await h.post("answer", { id, answer: yes }, {})).status).toBe(403);
    expect((await h.post("dismiss", { id }, {})).status).toBe(403);
    h.setCaller("machine");
    expect((await h.post("answer", { id, answer: yes })).status).toBe(403);
    expect((await h.get(id)).status).toBe("open");
  });

  test("submitting the card form (bb thread interactions respond): not counted, the card comes back", async () => {
    const h = await harness();
    const { id, call } = await h.ask();
    h.forms[0]!.submit(yes);
    await h.tick();
    expect(h.forms[0]!.detail).toContain("not counted");
    expect(call.done).toBe(false);
    expect((await h.get(id)).status).toBe("open");
    expect(h.forms.map((f) => f.open)).toEqual([false, true]);
  });
});

describe("the owner's paths", () => {
  test("Decisions page: the tool call resumes with the answer", async () => {
    const h = await harness();
    const { id, call } = await h.ask();
    expect((await h.post("answer", { id, answer: yes })).status).toBe(200);
    expect(await call.promise).toContain("Owner's decision: option 1");
    expect(await h.get(id)).toMatchObject({ status: "answered", via: "page" });
    expect(h.forms[0]!.open).toBe(false);
  });

  test("thread card: the route records, the form submit closes; the submitted value is ignored", async () => {
    const h = await harness();
    const { id, call } = await h.ask();
    expect((await h.post("answer", { id, answer: yes, card: true })).status).toBe(200);
    h.forms[0]!.submit({ answers: [{ choice: 2, comment: "forged" }] });
    expect(await call.promise).toContain("option 1");
    expect(h.forms[0]!.detail).toContain("option 1");
    expect(await h.get(id)).toMatchObject({ status: "answered", via: "thread" });
  });

  test("thread card whose submit never arrives still delivers the answer", async () => {
    const h = await harness();
    const { id, call } = await h.ask();
    await h.post("answer", { id, answer: yes, card: true });
    expect(await call.promise).toContain("option 1");
  }, 10_000);

  test("nobody waits (bb decisions ask): the answer comes as a message", async () => {
    const h = await harness();
    const id = idIn((await h.cli("thr_child", ...cliAsk)).stdout!);
    expect((await h.post("answer", { id, answer: yes })).status).toBe(200);
    expect(h.messages[0]!.text).toStartWith("[bb decisions] The owner answered");
  });

  test("Not now on the page cancels", async () => {
    const h = await harness();
    const { id, call } = await h.ask();
    expect((await h.post("dismiss", { id })).status).toBe(200);
    expect((await call.promise).content[0].text).toContain("did not answer");
    expect((await h.get(id)).status).toBe("cancelled");
  });
});

describe("withdraw", () => {
  test("the asker takes back its question: not an answer", async () => {
    const h = await harness();
    const id = idIn((await h.cli("thr_child", ...cliAsk)).stdout!);
    expect((await h.cli("thr_child", "withdraw", id, "--reason", "no longer needed")).exitCode).toBe(0);
    expect(await h.get(id)).toMatchObject({ status: "withdrawn", answer: null, via: null, withdrawn: { by: "thr_child", reason: "no longer needed" } });
    expect(h.messages).toEqual([]);
    expect((await h.post("answer", { id, answer: yes })).status).toBe(400);
  });

  test("the parent takes back a child's waiting question: the child resumes, told it is no approval", async () => {
    const h = await harness();
    const { id, call } = await h.ask("thr_child");
    expect((await h.cli("thr_parent", "withdraw", id, "--reason", "fact: PR #1")).exitCode).toBe(0);
    const result = await call.promise;
    expect(result).toContain("fact: PR #1");
    expect(result).toContain("not a decision or an approval by the owner");
    expect((await h.get(id)).status).toBe("withdrawn");
  });

  test("an unrelated thread cannot; nor can anyone after the owner answered", async () => {
    const h = await harness();
    const { id } = await h.ask();
    expect((await h.cli("thr_other", "withdraw", id, "--reason", "x")).exitCode).toBe(1);
    expect((await h.get(id)).status).toBe("open");
    await h.post("answer", { id, answer: yes, card: true });
    expect((await h.cli("thr_child", "withdraw", id, "--reason", "x")).stderr).toContain("already answered");
  });
});

describe("a plugin reload keeps every question", () => {
  const reload = async () => {
    const before = await harness();
    const { id, call } = await before.ask();
    await before.dispose();
    const after = await harness({ db: before.db });
    await after.tick();
    return { id, call, after };
  };

  test("still open, the card comes back, the answer arrives as a message", async () => {
    const { id, call, after } = await reload();
    expect(await call.promise).toContain("stayed open");
    expect((await after.get(id)).status).toBe("open");
    expect(after.forms.map((f) => f.open)).toEqual([true]);
    expect(after.messages[0]!.text).toContain("Do not decide for the owner");
    expect((await after.post("answer", { id, answer: yes, card: true })).status).toBe(200);
    after.forms[0]!.submit(yes);
    await after.tick();
    expect(await after.get(id)).toMatchObject({ status: "answered", via: "thread" });
    expect(after.messages.at(-1)!.text).toContain("The owner answered");
  });

  test("the reopened card still cannot be answered by an agent, and can be withdrawn", async () => {
    const { id, after } = await reload();
    after.forms[0]!.submit(yes);
    await after.tick();
    expect((await after.get(id)).status).toBe("open");
    expect((await after.cli("thr_parent", "withdraw", id, "--reason", "x")).exitCode).toBe(0);
    await after.tick();
    expect(after.messages.at(-1)!.text).toContain("not a decision or an approval");
    expect(after.forms.every((f) => !f.open)).toBe(true);
  });

  test("a second reload reopens the card once more, without a second notice", async () => {
    const { id, after } = await reload();
    await after.dispose();
    const third = await harness({ db: after.db });
    await third.tick();
    expect((await third.get(id)).status).toBe("open");
    expect(third.forms.length).toBe(1);
    expect(third.messages).toEqual([]);
  });
});

describe("the agent calls ask_owner again after a reload", () => {
  const reloaded = async () => {
    const before = await harness();
    const { id } = await before.ask();
    await before.dispose();
    const after = await harness({ db: before.db, settings: { push: "on" } });
    await after.tick();
    return { id, after };
  };
  const questions = (question: string) => ({ questions: [{ question, options: [{ label: "Apply abc" }, { label: "Do not apply" }], recommended: 1 }] });

  test("the same questions join the open one: no second question, push or card", async () => {
    const { id, after } = await reloaded();
    const result = after.tool().execute(questions("TEST: apply the change?"), { threadId: "thr_child" });
    await after.tick();
    expect((await after.rpc().list!(null)).open.map((d: { id: string }) => d.id)).toEqual([id]);
    expect(after.pushes).toEqual([]);
    expect(after.forms.map((f) => f.open)).toEqual([false, true]);
    await after.post("answer", { id, answer: yes });
    expect(await result).toContain("option 1");
    expect(await after.get(id)).toMatchObject({ status: "answered" });
    // only the reload notice: the answer came as the tool result
    expect(after.messages.length).toBe(1);
  });

  test("other questions, or another thread, are new ones", async () => {
    const { after } = await reloaded();
    void after.tool().execute(questions("TEST: something else?"), { threadId: "thr_child" });
    void after.tool().execute(questions("TEST: apply the change?"), { threadId: "thr_other" });
    await after.tick();
    expect((await after.rpc().list!(null)).open.length).toBe(3);
    await after.dispose();
  });

  test("a question a live call already waits on is not joined", async () => {
    const h = await harness();
    await h.ask();
    await h.ask();
    expect((await h.rpc().list!(null)).open.length).toBe(2);
  });
});

describe("settings", () => {
  test("the tool keeps its name, and the CLI is bb decisions", async () => {
    const h = await harness();
    expect(h.tool().name).toBe("ask_owner");
    expect(h.cliName()).toBe("decisions");
  });

  test("the rule can be turned off or extended", async () => {
    expect((await harness()).tool().instructions).toContain("ask_owner");
    expect((await harness({ settings: { promptRule: false } })).tool().instructions).toBeUndefined();
    const extra = (await harness({ settings: { extraInstructions: "  Never ask about names.  " } })).tool().instructions!;
    expect(extra).toContain("ask_owner");
    expect(extra).toEndWith("Never ask about names.");
    const long = (await harness({ settings: { extraInstructions: "x".repeat(9000) } })).tool().instructions!;
    expect(long.length).toBe(4096);
  });

  test("the card time is clamped to 1–7 days", async () => {
    for (const [cardDays, days] of [[2, 2], [30, 7], [0, 7], [-3, 1]] as const) {
      const h = await harness({ settings: { cardDays } });
      await h.ask();
      expect(h.forms[0]!.timeoutMs).toBe(days * 24 * 3_600_000);
      await h.dispose();
    }
  });

  test("language and push apply to the next question without a reload", async () => {
    const h = await harness({ settings: { push: "on" } });
    await h.ask();
    expect(h.pushes[0]!.title).toStartWith("Decision needed: ");
    h.set({ language: "ru" });
    await h.cli("thr_child", ...cliAsk);
    expect(h.pushes[1]!.title).not.toStartWith("Decision needed: ");
    h.set({ push: "off" });
    await h.cli("thr_child", ...cliAsk);
    expect(h.pushes.length).toBe(2);
  });
});
