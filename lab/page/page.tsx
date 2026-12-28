import "@knurl/ui/styles.css";
import "./page.css";
import { createRoot } from "react-dom/client";
import type { LabInfo } from "../src/server";
import { get } from "./api";
import { App } from "./App";

const root = createRoot(document.getElementById("root")!);
get<LabInfo>("/api/lab").then(
  (lab) => root.render(<App lab={lab} />),
  (e: Error) => root.render(<p className="alone">The Failure Explorer doesn't answer: {e.message}</p>),
);
