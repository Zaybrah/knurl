import manifest from "@knurl/detector-onnx/model.json";

/** What a camera log says about this app when it begins. */
export const logAbout = () => ({ version: __KNURL_VERSION__, model: manifest.file });
