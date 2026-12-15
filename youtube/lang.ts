// The page's dictionary: the "language" setting, read once with the page config.
import { createContext, useContext } from "react";
import { strings, type Strings } from "./strings";

export const LangContext = createContext<Strings>(strings("en"));
export const useStrings = (): Strings => useContext(LangContext);
