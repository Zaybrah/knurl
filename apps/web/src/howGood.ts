/**
 * How the camera model does on photos of a real board that it wasn't trained on: the darts it gets right, and the turns
 * with a mistake. A new model changes only these two here, and by hand README.md, docs/self-hosting.md and
 * packages/detector-onnx. Of all those photos, and of only the ones that nobody looked at while making the model, take the
 * figure that sounds worse.
 */
export const DARTS_RIGHT = "about 4 in 5";
export const TURNS_WRONG = "nearly half of the turns";
