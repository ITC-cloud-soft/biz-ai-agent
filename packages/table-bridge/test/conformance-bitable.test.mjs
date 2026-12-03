// The Bridge v1 conformance suite on a Feishu Bitable source — against a FAKE of the Feishu open API (test/fake-feishu.mjs),
// not the real service. The Bridge state is a SQLite file.
import { runConformance } from './conformance-run.mjs'

await runConformance('bitable')
