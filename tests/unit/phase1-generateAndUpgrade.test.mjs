import test from 'node:test'
import { generateAndUpgrade } from './migration-lifecycle-cases.mjs'

test('EDGE-2 & EDGE-3: Full real drizzle-kit generate lifecycle with verifySchema: true + legacy 0000 upgrade with future migrations', generateAndUpgrade)
