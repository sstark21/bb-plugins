// Splits a stored summary into markdown text and slide images.

export type Part = { type: "text"; text: string } | { type: "slide"; n: string; alt: string };

export function splitSlides(markdown: string): Part[] {
  const parts: Part[] = [];
  const image = /!\[([^\]\n]*)\]\(slides\/(\d{3})\.jpg\)/g;
  let from = 0;
  const text = (to: number) => {
    const chunk = markdown.slice(from, to).trim();
    if (chunk) parts.push({ type: "text", text: chunk });
  };
  for (let m = image.exec(markdown); m; m = image.exec(markdown)) {
    text(m.index);
    parts.push({ type: "slide", n: m[2]!, alt: m[1]! });
    from = m.index + m[0].length;
  }
  text(markdown.length);
  return parts;
}
