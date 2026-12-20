import test from 'node:test'
import { interruptUpgrade } from './migration-lifecycle-cases.mjs'

test('EDGE-4: Interrupted --upgrade-legacy rolls back atomically on table/column/index/verification failure and retries cleanly', interruptUpgrade)
