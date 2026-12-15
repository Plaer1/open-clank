# Represent absence and failure

An enum represents a choice among named alternatives. Rust's Option can hold Some(value) or None. With checked arithmetic, the result can explicitly say that the calculation exceeded the type's range.

In `Option<T>`, T names the type of value inside Some. The operation `checked_add` returns Some with the sum when it fits, or None when it would overflow. Match the two cases to show the number or explain that it was too large.

A related type, `Result<T,E>`, carries either a successful value in Ok or an error in Err. Calling `unwrap` on None or Err causes a panic, so code that expects those outcomes needs to handle them.

**Try:** For `x.checked_add(1)` on u32, state results for 2 and u32::MAX. Sketch how to display either a value or an overflow message.
