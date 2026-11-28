Write the public review exactly as the rubric requests. Only if it has numbered findings, append a private appendix after the complete review. Start it with the following marker alone on a line:

<!-- jev-options -->

After the marker, output one JSON object (no code fence). Key it by the exact finding IDs from the table. For each finding, draft the following alternative recommendations for an independent checker. Use one concrete, standalone sentence per option, or null for an option that cannot be defended. Never invent a counterargument just to fill a slot.

- `fix`: who encounters the failure, its consequence, and the smallest sufficient fix (not necessarily the reviewer's original suggestion).
- `defer`: what real problem remains, why the change is disproportionate today, and the specific trigger for revisiting it.
- `dismiss`: cite the code or invariant that already handles or contradicts the claim. Being rare is not a reason to dismiss a serious failure.
- `human`: always supply the specific question a maintainer must resolve if the code alone can't settle the trade-off.

Keep alternatives short. Assess footprint by affected behavior, callers, persistence, compatibility and operational risk, not lines of code.
