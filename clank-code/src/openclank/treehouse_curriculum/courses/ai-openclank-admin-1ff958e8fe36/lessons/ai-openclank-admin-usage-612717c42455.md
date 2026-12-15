# Count the whole request bundle

A conversation may send work to another model. To estimate the whole request, include the parent and any delegated calls once each. Where the report includes cached input inside total input, subtract it before pricing fresh input.

- Usage may be split across a parent request and delegated work. Cached input is a category within input, not extra input to add twice.
- A cost estimate needs the applicable current price and billing rules. A count alone does not supply them.

**Offline receipt:** parent input 1000 tokens, of which 600 cached; parent output 100. Worker input 400, output 20, omitted from the parent-only display. Bundle input is 1400, output 120. Prices are unknown.

Report the scope and missing price facts. Do not turn a partial dashboard number into a total spend claim.

For a full comparison, inspect matching account, period, model/route and delegated-request filters plus the provider's applicable billing records. Do not infer missing worker usage from a parent-only filter.
