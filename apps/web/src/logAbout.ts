import { IN_LINE } from "@knurl/protocol/detector";
import { currentModel } from "./whichModel";

/** What a camera log says about this app when it begins. */
export const logAbout = () => ({ version: __KNURL_VERSION__, model: currentModel().file, inLine: IN_LINE.on });
