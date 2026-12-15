//! Expand SPEC 7.4.7/8 fixed tables into the native codec's bounded plain table.
//! Deferred-count streams have their own framing and trailer validation.
use super::{atom, key, split_unquoted, unquoted_bracket, DecodeError, MAX_VALUES};
use crate::{
    codec,
    parser::{self, Value, MAX_BYTES},
};
use std::collections::HashSet;
use DecodeError::Invalid;

fn put(out: &mut String, s: &str) -> Result<(), DecodeError> {
    if s.len() > MAX_BYTES - out.len() {
        return Err(DecodeError::TooLarge);
    }
    out.push_str(s);
    Ok(())
}

fn scalar(s: &str, allow_missing: bool) -> Result<String, DecodeError> {
    if s == "~" && allow_missing {
        return Ok(s.into());
    }
    if s == "~"
        || s == "^"
        || (s.starts_with("^{") && s.ends_with('}'))
        || (s.is_empty() && !allow_missing)
    {
        return Err(Invalid);
    }
    let value = match atom(s) {
        Ok(value) => value,
        Err(_) if s.starts_with('"') => return Err(Invalid),
        Err(_) => {
            if matches!(
                parser::parse(s.as_bytes()),
                Err(parser::Reject::NumericDomain)
            ) {
                return Err(Invalid);
            }
            Value::String(s.into())
        }
    };
    codec::stream_scalar(&value).map_err(|_| Invalid)
}

fn assignment(s: &str) -> Result<(&str, Option<&str>), DecodeError> {
    let parts = split_unquoted(s, b'=')?;
    Ok((
        parts[0],
        (parts.len() > 1).then(|| &s[parts[0].len() + 1..]),
    ))
}

fn next_row<'a>(
    lines: &mut std::str::SplitTerminator<'a, char>,
    indent: &str,
) -> Result<&'a str, DecodeError> {
    let row = lines
        .next()
        .and_then(|l| l.strip_prefix(indent))
        .ok_or(Invalid)?;
    if row.starts_with("## ") || row.starts_with("##!") {
        return Err(Invalid);
    }
    Ok(row)
}

struct Column {
    wire_name: String,
    name: String,
    constant: Option<String>,
    is_key: bool,
}

struct Table<'a> {
    prefix: &'a str,
    columns: Vec<Column>,
    group: Option<String>,
    count: usize,
    width: usize,
    indent: String,
}

impl<'a> Table<'a> {
    fn parse(line: &'a str) -> Result<Option<Self>, DecodeError> {
        let text = line.trim_start_matches(' ');
        let outer = &line[..line.len() - text.len()];
        let (header, indent) = if let Some(h) = text.strip_prefix("## ") {
            (h, outer.to_string())
        } else if let Some((index, h)) =
            text.split_once(' ').filter(|(idx, _)| idx.starts_with('@'))
        {
            if index[1..].parse::<usize>().is_err() {
                return Ok(None);
            }
            (h, format!("{outer}  "))
        } else {
            return Ok(None);
        };
        let Some(start) = unquoted_bracket(header) else {
            return Ok(None);
        };
        let Some((n, declaration)) = header[start + 1..].split_once("]{") else {
            return Ok(None);
        };
        if !declaration.contains('=') {
            return Ok(None);
        }
        let parts = split_unquoted(declaration, b'}')?;
        let Some((&suffix, _)) = parts.split_last().filter(|(_, front)| !front.is_empty()) else {
            return Err(Invalid);
        };
        let fields = &declaration[..declaration.len() - suffix.len() - 1];
        let group = suffix.strip_prefix(" group=").map(key).transpose()?;
        let entries = split_unquoted(fields, b',')?;

        if group.is_none()
            && !entries
                .iter()
                .any(|e| assignment(e).is_ok_and(|(_, v)| v.is_some()))
        {
            return Ok(None);
        }
        if !suffix.is_empty() && group.is_none() {
            return Err(Invalid);
        }
        let count = n.parse::<usize>().map_err(|_| Invalid)?;
        if count > MAX_VALUES {
            return Err(DecodeError::TooManyValues);
        }
        let mut columns = Vec::new();
        let mut names = HashSet::new();
        for entry in entries {
            let (name, value) = assignment(entry)?;
            let is_key = name.starts_with('@');
            let name = key(name.strip_prefix('@').unwrap_or(name))?;
            if !names.insert(name.clone()) || (is_key && group.is_none()) {
                return Err(Invalid);
            }
            let wire_name = codec::stream_key(&name).map_err(|_| Invalid)?;
            columns.push(Column {
                wire_name,
                name,
                constant: value.map(|v| scalar(v, false)).transpose()?,
                is_key,
            });
        }
        if let Some(g) = &group {
            if columns.iter().filter(|c| c.is_key).count() != 1
                || !columns
                    .iter()
                    .any(|c| &c.name == g && !c.is_key && c.constant.is_none())
            {
                return Err(Invalid);
            }
        }
        let width = columns
            .iter()
            .filter(|c| c.constant.is_none() && Some(&c.name) != group.as_ref())
            .count();
        if width == 0 {
            return Err(Invalid);
        }

        Ok(Some(Self {
            prefix: &line[..line.len() - declaration.len()],
            columns,
            count,
            group,
            width,
            indent,
        }))
    }
    fn write(
        &self,
        lines: &mut std::str::SplitTerminator<'_, char>,
        out: &mut String,
    ) -> Result<(), DecodeError> {
        let Self {
            prefix,
            columns,
            count,
            group,
            width,
            indent,
        } = self;
        put(out, prefix)?;
        for (i, c) in columns.iter().enumerate() {
            if i != 0 {
                put(out, ",")?;
            }
            put(out, &c.wire_name)?;
        }
        put(out, "}\n")?;
        let mut group_left = 0;
        let mut group_value = String::new();
        let mut groups = HashSet::new();
        let mut keys = HashSet::new();
        for i in 0..*count {
            if let Some(g) = group {
                if group_left == 0 {
                    let row = next_row(lines, indent)?;
                    let (pair, size) = row
                        .strip_suffix(']')
                        .and_then(|r| r.rsplit_once(" ["))
                        .ok_or(Invalid)?;
                    let (name, val) = assignment(pair)?;
                    group_left = size.parse::<usize>().map_err(|_| Invalid)?;
                    if key(name)? != *g || group_left == 0 || group_left > count - i {
                        return Err(Invalid);
                    }
                    group_value = scalar(val.ok_or(Invalid)?, false)?;
                    if !groups.insert(group_value.clone()) {
                        return Err(Invalid);
                    }
                }
                group_left -= 1;
            }
            let cells = split_unquoted(next_row(lines, indent)?, b'|')?;
            if cells.len() != *width {
                return Err(Invalid);
            }
            let mut cells = cells.into_iter();
            put(out, indent)?;
            for (j, c) in columns.iter().enumerate() {
                let converted;
                let v = if Some(&c.name) == group.as_ref() {
                    &group_value
                } else if let Some(v) = &c.constant {
                    v
                } else {
                    converted = scalar(cells.next().ok_or(Invalid)?, true)?;
                    &converted
                };
                if c.is_key && (v == "~" || !keys.insert(v.clone())) {
                    return Err(Invalid);
                }
                if j != 0 {
                    put(out, "|")?;
                }
                put(out, v)?;
            }
            put(out, "\n")?;
        }

        Ok(())
    }
}

pub(super) fn expand(input: &str) -> Result<Option<String>, DecodeError> {
    let mut lines = input.split_terminator('\n');
    let mut output = None;
    let mut consumed = 0;
    while let Some(line) = lines.next() {
        if let Some(table) = Table::parse(line)? {
            let out = output.get_or_insert_with(|| input[..consumed].to_owned());
            table.write(&mut lines, out)?;
        } else if let Some(out) = &mut output {
            put(out, line)?;
            put(out, "\n")?;
        }
        // Until a factored table is found, input is passed through without copying.
        if output.is_none() {
            consumed += line.len() + 1;
        }
    }
    Ok(output)
}
