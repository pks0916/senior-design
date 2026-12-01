import Icon from "./Icon";
const comparisons = [
  {
    icon: "history",
    area: "A history you can use",
    before: "The last 15 events, stored in one browser.",
    after:
      "Shared history with search, date and confidence filters, and full CSV export.",
  },
  {
    icon: "check",
    area: "Learn from each capture",
    before: "A prediction, with no way to record a correction.",
    after:
      "Human review, saved notes, and a queue of captures that still need a second look.",
  },
  {
    icon: "pulse",
    area: "Status you can trust",
    before: "A connection badge and a fixed deterrent label.",
    after:
      "Health-report freshness, device readings, and a clear distinction between queued and activated.",
  },
  {
    icon: "shield",
    area: "A demonstration without hardware",
    before: "The original screen depended on a running system.",
    after:
      "An isolated sample mode for showing the full workflow without sending physical commands.",
  },
];
export default function ProjectProgress() {
  return (
    <div className="project-progress">
      <section className="project-manifesto">
        <div>
          <span className="eyebrow">UCONN SENIOR DESIGN · 2026–27</span>
          <h2>
            A prototype.
            <br />A stronger foundation.
          </h2>
          <p>
            We’re building on the previous team’s work to make Bear-Be-Gone
            easier to operate, easier to inspect, and more useful to evaluate.
          </p>
        </div>
        <div className="project-emblem">
          <Icon name="bear" size={70} />
          <span>BEAR-BE-GONE</span>
          <small>CSE 35 + ECE 2721</small>
        </div>
      </section>
      <div className="section-intro">
        <div>
          <span className="eyebrow">THE DIFFERENCE</span>
          <h2>What changed, and why it matters.</h2>
        </div>
        <span className="outlined-tag">
          Inherited → Current software preview
        </span>
      </div>
      <div className="comparison-grid">
        {comparisons.map((item, index) => (
          <article className="comparison-card" key={item.area}>
            <div className="comparison-top">
              <span>0{index + 1}</span>
              <Icon name={item.icon} size={23} />
            </div>
            <h3>{item.area}</h3>
            <div className="comparison-before">
              <span>INHERITED</span>
              <p>{item.before}</p>
            </div>
            <div className="comparison-after">
              <span>THIS PREVIEW</span>
              <p>{item.after}</p>
            </div>
          </article>
        ))}
      </div>
      <section className="validation-split">
        <div>
          <span className="eyebrow">WORKING SOFTWARE</span>
          <h2>
            Built to demonstrate.
            <br />
            Designed to be tested.
          </h2>
          <p>
            The local preview includes persistent records, review and export
            workflows, device-state handling, and software tests. Its sample
            data is deliberately labeled.
          </p>
          <div className="project-chips">
            <span>
              <Icon name="check" size={15} />
              Saved event history
            </span>
            <span>
              <Icon name="check" size={15} />
              Capture review
            </span>
            <span>
              <Icon name="check" size={15} />
              Sample demonstration
            </span>
          </div>
        </div>
        <div>
          <span className="eyebrow">STILL TO VALIDATE</span>
          <h3>The field has the final say.</h3>
          <ul>
            <li>Bear detection accuracy on a controlled evaluation set</li>
            <li>Raspberry Pi, camera, and network behavior</li>
            <li>Physical horn/light delivery and response</li>
            <li>Real deterrence effectiveness</li>
          </ul>
          <p>
            Interface improvements are not evidence of better detection or
            successful deterrence.
          </p>
        </div>
      </section>
      <section className="team-strip">
        <div>
          <span className="eyebrow">BUILT TOGETHER</span>
          <h2>One system. Two disciplines.</h2>
        </div>
        <div>
          <strong>CSE Team 35</strong>
          <p>
            Andy Vo · Jason Grewal · Khaled Khan
            <br />
            Amareen Singh · Parth Sachdev
          </p>
        </div>
        <div>
          <strong>ECE Team 2721</strong>
          <p>Hardware collaboration</p>
          <strong className="sponsor-label">Sponsor</strong>
          <p>Holly Beum · Interface Technologies</p>
        </div>
      </section>
      <p className="project-credit">
        Built on the inherited Bear-Be-Gone prototype. This page describes the current software update. Hardware and field
        validation are tracked separately; this website does not claim verified
        wildlife detection or deterrence results.
      </p>
    </div>
  );
}
