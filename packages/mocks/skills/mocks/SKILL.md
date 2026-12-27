---
name: mocks
description: Define trusted HTTP mock responses and check isolated outbound calls in Blackbox.
---

Keep reviewed TypeScript definitions in `.blackbox/mocks/<dependency>.ts`.
Use a distinct named export for each response. Match a literal path and synthetic payload.
Keep real API keys and customer data out of definitions. Never forward unmatched requests.

Apply a definition before the stimulus. Inspect the mock journal before reset or teardown.
Confirm the actual provider reply reached the application. Record omitted calls and
unavailable evidence explicitly. A mock receipt establishes delivery to this local
peer only. It cannot establish delivery to the real service.
