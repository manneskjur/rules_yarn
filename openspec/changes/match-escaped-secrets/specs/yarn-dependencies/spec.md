## ADDED Requirements

### Requirement: No secret setting reaches the pin file or a message
The pin target SHALL refuse to write a URL that holds the value of one of the developer's secret Yarn settings, in the path, query, fragment or user name and password, as written or however percent-escaped, whatever characters the value holds, and a URL escaped more than 16 times over. No message of the pin target SHALL show such a value, nor the query and fragment of a URL with a parameter that may carry a credential.

#### Scenario: A secret with characters a URL escapes
- **WHEN** a secret holds `+`, `=`, `/` or `%`, and a URL holds it escaped, once or more
- **THEN** the URL is refused, naming the setting and not the value

#### Scenario: An escape that cannot be decoded
- **WHEN** a URL holds an escaped secret, and elsewhere a `%` that starts no escape
- **THEN** the URL is refused

#### Scenario: A parameter that may carry a credential
- **WHEN** a message shows a URL with such a parameter
- **THEN** it shows nothing of the URL's query and fragment

#### Scenario: Secrets that overlap
- **WHEN** a message holds one secret within another, or two that share characters
- **THEN** it shows no part of either

#### Scenario: A long URL escaped very often
- **WHEN** the registry gives a URL escaped thousands of times over
- **THEN** the pin target refuses it, in a time that grows only with its length
