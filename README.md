# quedicelaciencia — what does science say?

[![CI](https://github.com/Jamarlli/quedicelaciencia/actions/workflows/ci.yml/badge.svg)](https://github.com/Jamarlli/quedicelaciencia/actions/workflows/ci.yml)

[Español](README.es.md)

You ask a question (*"Is milk good for your bones?"*) and **[quedicelaciencia](https://quedicelaciencia.pages.dev/en/)** searches the scientific literature, reads the abstract of every paper it finds, decides what each one says about your question and how strong a study it is, and gives you a verdict weighted by the quality of the evidence, with the key papers cited.

![quedicelaciencia: the page for the question "Is milk good for your bones?"](docs/screenshot.png)

**Try it:** the example questions on the home page are already analysed and open to everyone, for instance [Is coffee bad for your heart?](https://quedicelaciencia.pages.dev/en/q/is-coffee-bad-for-your-heart). You can also ask your own: a new analysis of 100 papers costs about a third of a US cent (the exhaustive search, about 3 cents), so there is a captcha, a per-IP limit and a spending cap of 5 € a month and about 0.55 $ a day (past it, new questions wait until the next day or month; saved ones are still shown).

## Why

Counting papers is not the same as weighing evidence. Ten small cross-sectional studies should not outvote one good meta-analysis; a retracted paper should not count at all; seventeen papers from the same research group are not seventeen independent confirmations. And sometimes the honest answer is *"there is not enough evidence"*.

quedicelaciencia makes those rules explicit and applies them the same way to every question, in any field (health, social sciences, physics…), in Spanish and English, for people who are not scientists. Every step can be checked: each paper links to its source and shows how it was classified, and anyone can report a wrong classification.

## How it works

1. **Plan.** The question is translated to English if needed, split into concepts and expanded with synonyms and broader terms from MeSH and Wikidata. The field (health, physics, economics…) is detected, because a study in mice counts very little for a question about people, but that penalty makes no sense in physics.
2. **Search.** Europe PMC, OpenAlex, Semantic Scholar and, for physics and computer science, arXiv. Results are deduplicated and the best designs and most cited papers go first. The exhaustive search (up to 1,000 papers) also follows the references of systematic reviews.
3. **Classification.** For each abstract, a decision model answers four closed questions: does it address the question; what does it answer (yes, no, partial, no effect, inconclusive); what is the study design; is it in humans. It picks from fixed options with probabilities and does not write text.
4. **Verdict** (`src/core/evidence.ts`, `src/core/reliability.ts`). Plain, deliberately simple rules:
   - each paper weighs *design × relevance × confidence*: meta-analysis 1.0, RCT 0.8, cohort 0.55, cross-sectional 0.3, narrative review 0.15, animal or in vitro 0.1; non-human studies × 0.3 when the question is about people;
   - retracted papers do not count; when 3 or more papers share at least 2 authors, each weighs 1/√n, so they count as one group rather than independent confirmations;
   - a side wins only if it gathers at least 35 % of the weight and 1.3 times the other side. If most of the evidence is inconclusive, the verdict says there is no solid evidence, unless what does conclude points clearly one way (at least 25 % of the weight and 4 times the other side). When the studies are split and there are at least 10 systematic reviews, the headline follows the reviews. With fewer than 3 relevant papers, it says there is not enough evidence;
   - certainty (very low to high) is inspired by GRADE: how much weight, how many strong designs agree, how much the studies agree;
   - the plain-language summary comes from templates, with numbered citations (`src/core/summary.ts`). No generative model writes any of it.

The page [How it works](https://quedicelaciencia.pages.dev/en/how-it-works) explains all this, its limits and what data is kept, for a general audience.

**Limits.** It reads abstracts, not full texts. The classifier makes mistakes (that is what the "Wrong classification?" button is for). It does not judge journals or topics: only signals that can be checked. It is not medical advice and does not replace a systematic review.

## The classifier, and the plan to make it open

Today the classification is done by [Jev](https://typesafe.ai) (TypeSafe), a hosted decision model behind a closed API. It is the only part of the project that is not open and the only one that costs money (capped at €5 a month).

The code does not depend on it: every call goes through a small interface (`DecisionModel` in `src/worker/decision/base.ts`: yes/no, choice and score questions with probabilities), and there is already a second implementation (`fake`, deterministic, used for tests and local development). **The plan is to replace Jev with an open classifier** that anyone can run and audit: one of our own, an existing open model, or a mix, checked against the same reference set before switching.

## Architecture

Everything runs on Cloudflare's free plan. The browser orchestrates the search in small steps (`src/core/pipeline.ts`) to stay within the Worker limits (10 ms of CPU and 50 outgoing requests per call). The Worker (Hono) serves the API, stores searches and classifications in D1 (SQLite) and renders a public page for each question (`/en/q/…`), readable without JavaScript.

```
src/core/     logic shared by browser and Worker (queries, verdict, summary, orchestration, i18n)
src/worker/   API and pages: sources, classifier, D1, limits, spending, indexing
src/client/   web interface (esbuild → public/app.js) and admin panel
public/       static site
migrations/   D1 schema
test/         unit tests (Vitest, local D1); test/live: real APIs
e2e/          browser tests (Playwright)
scripts/      example questions of the public demo
```

Costs and abuse are kept in check with a monthly cap on the classifier, per-IP limits (only a hash of the IP with a daily salt is stored), Turnstile and caching: a question already analysed is served from storage at no cost.

## Run it locally

Node ≥ 20. No keys needed: with `PAPERJEV_BACKEND=fake` the papers are real (Europe PMC) and the classifications random but deterministic.

```sh
npm install
cp .env.example .env                                   # as is: fake backend, no keys
npx wrangler d1 migrations apply paper-jev --local
npm run dev                                            # http://127.0.0.1:8787
npm test && npm run typecheck
```

Deployment, limits and the admin panel are described in the [Spanish README](README.es.md#despliegue).

Development happens in a private repository, which also deploys the site; this one is updated from it with each release, so its history starts here.

## Credits

[Europe PMC](https://europepmc.org) (EMBL-EBI), [OpenAlex](https://openalex.org) (OurResearch, with Unpaywall data), [Semantic Scholar](https://www.semanticscholar.org) (AI2), [arXiv](https://arxiv.org) (*thank you to arXiv for use of its open access interoperability*), [NCBI](https://www.ncbi.nlm.nih.gov) (MeSH, E-utilities), [Wikidata](https://www.wikidata.org), [MyMemory](https://mymemory.translated.net), classification by [Jev](https://typesafe.ai) (TypeSafe), hosting by [Cloudflare](https://www.cloudflare.com).

[MIT licence](LICENSE). Contributions: [CONTRIBUTING.md](CONTRIBUTING.md).
