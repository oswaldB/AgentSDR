/**
 * Rows allowed in one spreadsheet import.
 *
 * The cap is a request-shape guard, not a product rule: the uploaded file is
 * parsed in memory and written inside the same HTTP request, so an unbounded
 * sheet would pin a server worker and hold a pooled database connection for as
 * long as it takes. Raise it with IMPORT_MAX_ROWS when a list is larger.
 */
const configured = Number(process.env.IMPORT_MAX_ROWS);

export const MAX_IMPORT_ROWS = Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 20_000;

/**
 * Rows written per transaction. A campaign import used to run the whole file
 * in one transaction: at a few thousand rows that is one long-lived
 * transaction, which bloats the write-ahead log and turns a single bad row into
 * an all-or-nothing failure. Writing in chunks keeps each transaction short.
 */
export const IMPORT_CHUNK_ROWS = 500;
