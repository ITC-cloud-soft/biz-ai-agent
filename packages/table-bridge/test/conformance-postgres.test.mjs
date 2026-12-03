// The Bridge v1 conformance suite on PostgreSQL: FW_TEST_DATABASE_URL=postgres://<user>:<password>@<host>:5432/<db> (the database
// tb_conformance_test is created and dropped on that server). Unset or unreachable: skipped with a message.
import { runConformance } from './conformance-run.mjs'

await runConformance('postgres')
