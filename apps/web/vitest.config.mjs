import { mergeConfig } from "vitest/config";
import shared from "../../vitest.shared.mjs";
import page from "./vite.config.ts";

export default mergeConfig(page, shared);
