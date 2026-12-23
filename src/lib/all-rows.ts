/** Rows per request; the API of Supabase returns at most 1000 by default. */
const ROWS_PER_PAGE = 1000

interface RowsPage<Row, RequestError> {
  data: Row[] | null
  error: RequestError | null
  count: number | null
}

/**
 * Reads every row of a query, page by page. `fetchPage` runs the query with
 * `.range(from, to)`, an exact count, and an order that no two rows share.
 * Throws the error of a request that fails.
 */
export async function fetchAllRows<Row, RequestError>(fetchPage: (from: number, to: number) => PromiseLike<RowsPage<Row, RequestError>>): Promise<Row[]> {
  const rows: Row[] = []
  let total: number
  do {
    const { data, error, count } = await fetchPage(rows.length, rows.length + ROWS_PER_PAGE - 1)
    if (error)
      throw error
    if (!data?.length)
      break
    rows.push(...data)
    // The count decides, because the server can allow fewer rows per request
    total = count ?? rows.length
  } while (rows.length < total)
  return rows
}
