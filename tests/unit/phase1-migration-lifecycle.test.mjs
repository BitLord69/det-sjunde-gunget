import test from 'node:test'
import { adoptBaseline } from './migration-lifecycle-cases.mjs'

test('EDGE-1: --adopt-baseline is strictly bounded to 0000/0001 and leaves future structural & data-only migrations pending', adoptBaseline)
