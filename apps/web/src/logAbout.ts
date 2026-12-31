import { currentModel } from "./whichModel";

/** What a camera log says about this app when it begins. */
export const logAbout = () => ({ version: __KNURL_VERSION__, model: currentModel().file });
