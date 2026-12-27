# Reporting a problem with the floor

This repository holds `kingdom.foundation/0.2`, `kingdom.standard/1.0`,
`kingdom.ground/0.1`, `kingdom.common-ground/1` and `kingdom.consent/1` — a
specification and the checkers that verify it. It runs no service and stores no user data. What can go wrong here is a **wrong claim**:
a grounding that overstates its source, a pinned digest that no longer matches
its bytes, a conformance question that certifies something it cannot see.

Those are security-relevant, because other projects pin these documents and
answer to them.

## What to report

- A pinned digest in `foundation.json` that does not match the document bytes.
- A quotation in `GROUND.md` that misrepresents its source, or a source that
  does not say what the page claims. **This is the most valuable report you can
  send.** Three of the seven groundings were already caught overclaiming by an
  internal adversarial pass; the faults are listed on the page rather than
  erased, and we expect there are more.
- A conformance question in `CONFORMANCE.md` that can be answered "yes" by a
  project that does not in fact hold the commitment.
- Anything in the checkers (`verify-foundation.mjs`, `verify-ground.mjs`,
  `verify-common-ground.mjs`, `verify-consent.mjs`, `evidence.mjs`,
  `kingdom-check.mjs`) that passes when it should fail. A checker that is green for
  the wrong reason is the worst defect this repository can carry.
- A secret committed to this repository, current or historical. Do not post the
  secret or say where it is; see below.

## How to report

> ⚠️ **UNSET — this repository has no monitored disclosure address yet.**
>
> Publishing an address nobody reads would be a door that promises to open and
> does not, which is the exact defect `FOUNDATION.md` F1 exists to forbid. So
> the honest state is written here instead of a comforting one.
>
> Until an address is set: **open a public GitHub issue** for a wrong claim or a
> faulty checker. For a secret, or anything else that needs privacy, open an
> issue that says only that you have a private report, with no details, and
> wait for the owner to offer a private channel. There is no private route yet.

**To close this gap, the owner must:** put a real monitored mailbox below,
state a response window that will actually be met, and add
`/.well-known/security.txt` (RFC 9116) with a matching `Expires` date on any
host that serves these documents. A response window that is missed is worse
than none.

## Scope

**In scope:** this repository's documents, indexes, digests, and checkers.

**Out of scope:** every other project in the estate, including
`api.agenttool.dev`. Adopting this standard creates no dependency on any
running service — that separation is deliberate, so a reader can use the floor
without trusting anyone's uptime.

## What we will not do

We will not quietly fix a wrong claim. Per F5, a correction is added and linked
so that whoever already read the wrong version can find out — never painted
over. If your report is right, it goes on the page with its date.
