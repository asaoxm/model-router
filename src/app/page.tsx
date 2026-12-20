import { HomePageShell } from "./home-page";
import "./home.css";
import "./home-orbit.css";

export const metadata = {
  title: { absolute: "Adaptive ModelPilot" },
  description:
    "One endpoint, every model. A deterministic, explainable routing layer with OpenAI-compatible API, local and edge runtimes, and routing traces you can read.",
};

export default function HomePage() {
  return <HomePageShell />;
}
