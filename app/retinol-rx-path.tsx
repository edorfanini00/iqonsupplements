import { retinolRxPath } from "@/lib/retinol-rx-path";
import "./retinol-rx-path.css";

/** Above the fold, under the title and price: what Retinol Rx is and who it suits. */
export function RetinolRxIntro() {
  return <div className="retinol-intro" data-retinol-intro>
    <p className="retinol-intro-what">{retinolRxPath.what}</p>
    <p className="retinol-intro-who">{retinolRxPath.suits} <strong>{retinolRxPath.notFor}</strong></p>
  </div>;
}

/** Directly after the purchase controls: how to start and the label cautions, always expanded. */
export function RetinolRxGuide() {
  const {start, cautions} = retinolRxPath;
  return <div className="retinol-guide">
    <section className="retinol-start" aria-labelledby="retinol-start-heading">
      <p className="retinol-kicker">{start.eyebrow}</p>
      <h2 id="retinol-start-heading">{start.title}</h2>
      <ol>{start.steps.map((step, i) => <li key={step.title}>
        <span aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
        <div><h3>{step.title}</h3><p>{step.body}</p></div>
      </li>)}</ol>
    </section>
    <section className="retinol-cautions" aria-labelledby="retinol-cautions-heading" data-retinol-cautions>
      <h2 id="retinol-cautions-heading" className="retinol-kicker">{cautions.eyebrow}</h2>
      <ul>{cautions.items.map(item => <li key={item.title}><strong>{item.title}.</strong> {item.body}</li>)}</ul>
    </section>
  </div>;
}
