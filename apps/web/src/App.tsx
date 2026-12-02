import { CatalogChart } from "./components/CatalogChart";
import { Demo } from "./components/Demo";
import { FaqCta } from "./components/FaqCta";
import { Footer } from "./components/Footer";
import { Hero } from "./components/Hero";
import { RuntimesRoadmap } from "./components/RuntimesRoadmap";
import { TopBar } from "./components/TopBar";
import { ValueAndPipeline } from "./components/ValueAndPipeline";

export default function App() {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <TopBar />
      <main id="main">
        <Hero />
        <ValueAndPipeline />
        <Demo />
        <CatalogChart />
        <RuntimesRoadmap />
        <FaqCta />
      </main>
      <Footer />
    </>
  );
}
