# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary users are people who want a working web app from a natural-language request and do not want to create an account. They open the site, describe the app, answer or skip clarifying questions, approve a plan, operate the preview, and keep iterating in the same project.

Secondary users are operators who self-host the stack, and contributors who change the studio, service, harness, or sandbox template.

## Product Purpose

openAtom turns a natural-language request into a runnable web application. The build is visible while it runs. Source and versions persist. The user can keep editing, restore an earlier version, or publish a public URL when Fly is configured.

Success means a visitor can start from the home page, see real progress in the studio, and operate the generated preview.

## Positioning

The product is a self-hostable prompt-to-app studio with a plan gate, live preview, durable checkpoints, and verification that executes. Completion depends on a TypeScript check, a persistence round-trip in a real browser, and declared browser interactions.

This repository delivers the build studio. Advertising, SEO, and growth agents are out of scope. The project is independent open source and unaffiliated with Atoms or atoms.dev.

## Operating Context

A visitor uses the home page and studio in a browser. There is no sign-up. The browser stores an anonymous visitor token; projects belong to that token.

Local development uses the Next.js web app, the NestJS service, MySQL, Redis, OpenRouter, and E2B. Model calls go through Genkit. Public publish depends on optional Fly configuration.

Generated apps use the language of the request unless the user asks for another language.

## Capabilities and Constraints

Confirmed capabilities:

- Home page request, example prompts, text-file import, project list, and project delete.
- First-build clarifying questions, skippable defaults, plan draft, revise (bounded), and approval before implementation.
- Studio chat, live progress, operable preview, follow-up edits, and resume after refresh or disconnect.
- Code view, verification report with executed evidence, version list, and restore.
- Optional Fly publish and unpublish.
- Anonymous visitor identity and quota enforcement.

Confirmed constraints:

- OpenRouter and E2B credentials are required. Fly is optional; without it, publish reports that it is not configured.
- Model and Fly credentials stay on the service and do not enter the sandbox.
- Sandboxes expire. Checkpoints and versions in the database are the source of truth.
- Restore keeps history: restored source becomes the latest version. Preview data is not stored with versions. Published apps keep data on a Fly volume.
- Public access is quota-limited per visitor and globally, including concurrent builds and published apps. The current UI does not display the daily visitor quota.
- Losing browser site data loses access to that visitor’s projects.
- Secrets are not committed. `.env` stays local.
- Do not invent customer quotes, star counts, unused expert rosters, or capabilities that are not implemented.
- Visual editing, GitHub project sync, and multi-model racing are undecided and are not current product capabilities.

Terminology used in the product: home, studio, preview, report, versions, publish, visitor.

## Brand Commitments

The product name in the UI is `openAtom`.

Official Atoms mascot art, logos, and other trademark assets stay out of the product. Public documentation presents this repository as the independent open-source project openAtom.

## Evidence on Hand

On hand: the home page, studio, example requests, local runnable services, verification reports, and version restore.

Not on hand: customer testimonials, press, third-party endorsements, or a public production URL in this repository. Future work must not fabricate that evidence.

License and copyright live in `LICENSE`. Setup and operator instructions live in `README.md`. Visual system records live in `DESIGN.md`.

## Product Principles

- Let people start building before explaining how the system works.
- Show only steps and states that actually happen.
- Accept a build from executed checks, not from the model’s self-report.
- Treat generated code as untrusted, and keep credentials off the sandbox.
- Persist source in checkpoints and versions so a disposable sandbox can be rebuilt.
