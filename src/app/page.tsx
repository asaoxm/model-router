import { HomePageShell } from "./home-page";
import "./home.css";

export const metadata = {
  title: "ModelRouter — Adaptive Model Copilot",
  description:
    "One endpoint, every model. A deterministic, explainable routing layer with OpenAI-compatible API, local and edge runtimes, and routing traces you can read.",
};

export default function HomePage() {
  return <HomePageShell />;
}
