# 06 — Architecture

Draw the Rhode Island pipeline as it runs today. No code: the output is a
diagram, a decision log and a list of risks accepted on purpose.

## The idea

You make every decision; the agent never proposes a design.

| Skill | The agent is | It does | It never |
|---|---|---|---|
| `06-draw-the-architecture` | the scribe | interviews you zone by zone, then renders your answers | suggests a box, fills a zone you left empty, classifies a workload for you |

The diagram has five zones, left to right: Sources → Ingest → Lake →
Serving → Delivery. Each workload is classed as transactional (touch one
record safely), analytical (scan millions) or serving (the same answer,
thousands of times).

## What's in here

```
06_architecture/
├── README.md                    ← this overview, what's deferred
└── 06_architecture_runbook.md   ← the prompts, in order
```

Produced by this step (elsewhere in the repo):

- [`docs/architecture.mmd`](../docs/architecture.mmd): the Mermaid
  diagram of the system as it runs today.
- [`docs/architecture-decisions.md`](../docs/architecture-decisions.md):
  the decision log, with my reasons verbatim, and the named risks.
- `.claude/skills/06-draw-the-architecture/`: the agent skill.

## What came out of it

- One diagram and one decision log.
- Five risks accepted on the record, in the decision log.

## Decisions

**Draw what runs today.**

**Optimize and refresh are steps inside the Lake,** drawn as the arrows
bronze → silver and gate → catalog. Only the downloads are in Ingest.
Prefect runs the whole nightly build, drawn as dotted "runs" lines,
because Mermaid can't draw one box around several zones.

**One path to the catalog:** silver → contract gate → catalog, with the
refresh label on the last arrow.

**The Mermaid was checked by hand** in an online renderer. The agent had
no renderer, and nothing was installed for it.

## Not done here

- **Target-state diagram and its defence** (the kit's Prompts 4 and 5):
  to revisit when there's something to move toward.
- **Current state of an org system** (the kit's Prompt 3): skipped. There
  is no current org system to draw.
- **The five named risks are accepted, not fixed.** Provenance after 30
  days is the one to settle before a model depends on the lake.
