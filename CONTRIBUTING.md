# Contributing

Everyone is welcome to take part, especially authors of event stores and of tools that work with them. Be respectful, and argue about the matter rather than the person.

**Questions, problems and ideas** go into an [issue](https://github.com/dcb-events/dcb-http-api/issues). If a rule is unclear or cannot be implemented in your store, that is worth an issue too.

**Changes to the interface** start with an issue, before any code. Describe the problem, who has it, and which stores could support a solution. The interface has to stay

- *neutral*: nothing in it is specific to one store. What only some stores can do becomes a capability.
- *small*: what a client can do well enough with the existing endpoints is not added.
- *testable*: a rule that a client can observe gets a conformance check.

**Pull requests** for typos, bugs, clearer wording and new entries in the lists of [tools](README.md#tools) and [adapters](README.md#adapters) need no issue. For all of them:

- Keep to one topic and explain why the change is needed.
- Change `specification.md`, `openapi.yaml` and the conformance tests together, so that they never contradict each other. A new check needs a fault in the memory server that it notices.
- Say so if the change breaks existing servers or clients.
- Run `npm run lint-spec` and `npm test` in `conformance`, and `cargo test` in `gateway` if you change it. The tests cover the suite, the memory server and the examples in the README and the walkthrough.
- A maintainer reviews and merges.

Issues, pull requests and everything in this repository are in English.

By contributing, you agree that your contribution is published under the [MIT license](LICENSE).
