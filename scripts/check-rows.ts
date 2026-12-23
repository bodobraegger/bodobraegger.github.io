// Checks that fetchAllRows reads every row, also when the server returns fewer
// rows per request than asked for, and that it throws the error of a request.
//   pnpm check:rows
import assert from 'node:assert/strict'
import { fetchAllRows } from '../src/lib/all-rows'

function server(size: number, limit: number) {
  const table = Array.from({ length: size }, (_, index) => index)
  return async (from: number, to: number) => ({ data: table.slice(from, Math.min(to + 1, from + limit)), error: null, count: size })
}

for (const [size, limit] of [[0, 1000], [1000, 1000], [2500, 1000], [1092, 500]]) {
  const rows = await fetchAllRows(server(size, limit))
  console.log(`${size} rows, at most ${limit} per request: read ${rows.length}`)
  assert.deepEqual(rows, Array.from({ length: size }, (_, index) => index))
}
await assert.rejects(fetchAllRows(async () => ({ data: null, error: new Error('refused'), count: null })), /refused/)
