/**
 * Bump when parsing or redaction changes what is indexed: on the next sync every session is parsed again, repo files
 * and memory notes are read again, and snippets kept from deleted sessions get the new rules.
 */
export const PARSER_VERSION = 13;

/** The line a session records in place of the content of a secret file. */
export const SECRET_MARK = '[secret file: content not indexed]';
