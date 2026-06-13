# Codama ➤ Renderers ➤ Ruby

This package generates self-contained Ruby clients from your [Codama](https://github.com/codama-idl/codama) IDLs. The generated code has **no third-party Ruby dependencies** — it only uses the standard library (`digest`, `set`) and ships its own Borsh, base58, and PDA runtime.

## Installation

```sh
pnpm install @codama/renderers-ruby
```

## Usage

Add the following script to your Codama configuration file:

```json
{
    "scripts": {
        "ruby": {
            "from": "@codama/renderers-ruby",
            "args": ["clients/ruby/generated"]
        }
    }
}
```

Or use the visitor directly:

```js
import { renderVisitor } from '@codama/renderers-ruby';
import { visit } from '@codama/visitors-core';

visit(codamaNodeTree, renderVisitor('clients/ruby/generated'));
```

### Options

| Option                         | Type      | Default | Description                                                       |
| ------------------------------ | --------- | ------- | ----------------------------------------------------------------- |
| `deleteFolderBeforeRendering`  | `boolean` | `true`  | Delete the target directory before rendering.                     |
| `formatCode`                   | `boolean` | `true`  | Run `ruby -c` on every generated file (skipped if Ruby is absent). |
| `renderParentInstructions`     | `boolean` | `false` | Also render parent instructions when instructions have subs.      |
| `linkOverrides`                | `object`  | `{}`    | Override the import paths of link nodes.                          |

## Generated layout

For a program named `myProgram`, the renderer emits:

```
<out>/my_program.rb              # top-level require file
<out>/my_program/
    programs.rb                  # PROGRAM_ID, AccountMeta, Instruction
    errors.rb                    # ProgramError + error code constants and lookups
    accounts/<name>.rb           # account data classes (+ find_<name>_address PDA helpers)
    instructions/<name>.rb       # instruction data classes + build_<name> builders
    types/<name>.rb              # defined types (structs, scalar & data enums, aliases)
    shared/errors.rb             # MyProgram::Error base class for all raised errors
    shared/borsh.rb              # Borsh reader/writer runtime
    shared/pubkey.rb             # 32-byte Pubkey with base58 encode/decode
    shared/pda.rb                # create/find_program_address with ed25519 on-curve check
```

Everything is namespaced under `module MyProgram`. A quick tour:

```ruby
require_relative 'generated/my_program'

# Build an instruction.
ix = MyProgram.build_transfer(source: from_pubkey, destination: to_pubkey, amount: 1_000)
ix.program_id # => MyProgram::PROGRAM_ID
ix.accounts   # => [MyProgram::AccountMeta, ...]
ix.data       # => binary String (Borsh encoded, discriminator included)

# Decode and re-encode accounts.
account = MyProgram::Counter.from_bytes(account_data)
account.to_bytes == account_data # => true

# Derive PDAs.
address, bump = MyProgram.find_counter_address(authority: authority_pubkey)
```

### Conventions

The generated code targets Ruby >= 3.1 and is kept lint-clean against the
repository's `.rubocop.yml` (cosmetic size metrics and per-file module docs are
relaxed there, since generated code scales with the IDL; everything else is
fixed at the template level).

- Classes/modules are `PascalCase`; methods, files and fields are `snake_case`; constants are `SCREAMING_SNAKE_CASE`.
- Every file starts with `# frozen_string_literal: true`; constant byte strings (discriminators) and lookup tables are frozen.
- Generated data classes are value objects: `attr_reader` accessors, keyword-argument initializers, and explicit `==`/`eql?`/`hash`. Build new instances instead of mutating.
- Errors: everything raised by the client descends from `MyProgram::Error` (`Borsh::Error`, `Pda::Error`, `Pda::OnCurveError`, `ProgramError`). On-chain errors carry their numeric `code` — use `Errors.from_code(code)` / `Errors.message(code)` to look them up. All runtime error messages are prefixed with `<program_name>:` so call sites are easy to grep.
- Deserialization is defensive: reads past the end of the input raise `Borsh::Error` with the needed/available byte counts; unknown enum variant indices raise too.
- Serialization is deterministic: maps and sets encode in the `Hash`/`Set` insertion order (which decoding preserves). Sort entries first if the target program expects Borsh-canonical ordering.
- Scalar enums are modules with integer constants (e.g. `NonceState::INITIALIZED`).
- Data enums are a base class with one subclass per variant (e.g. `Mode::Active.new(rate: 1, owner: pk)`); tuple variants store their payload in a `fields` array.
- Options map to `nil` / value; bytes map to binary `String`s; u64/u128 are plain Ruby `Integer`s.
- Instruction args with `defaultValueStrategy: "omitted"` (discriminators) are not exposed and always encoded with their constant value.
- Instruction builders accept bare pubkeys or `AccountMeta` values for remaining accounts, and `nil` for optional accounts (encoded per the IDL's optional-account strategy).

## Contributing

### Setup

```sh
pnpm install
pnpm build
```

### Test

```sh
pnpm test:unit   # vitest unit tests (with enforced code coverage, see below)
pnpm test:e2e    # generates Ruby clients from the e2e IDLs, runs `ruby -c` on every file,
                 # lints everything with rubocop (skipped when not installed), runs the smoke
                 # tests, the conformance runner and the generated-code coverage check
```

The e2e projects are `dummy`, `system`, `memo`, `pump-fun` and `kitchen-sink`. To regenerate one manually:

```sh
pnpm build
node e2e/generate.cjs system
ruby e2e/system/main.rb
```

### Conformance vectors

`e2e/conformance_runner.rb` asserts the shared cross-language vector corpus in
`../conformance/vectors/*.json` (see `../conformance/README.md`) against the
generated runtime:

- `borsh`, `base58` and `pda` vectors run against the shared runtime of **all
  five** generated fixture clients; `sha256` vectors against `Digest::SHA256`
  (what the generated `shared/pda.rb` hashes with); `instruction` and
  `account` vectors against the generated builders and account classes of the
  fixture they reference.
- The runner prints passed/failed/skipped counts per mode and exits non-zero
  on any failure. When the corpus directory is not checked out it warns and
  exits zero.
- Documented skips (see `SKIPPED_VECTORS` in the runner): the runtime keeps
  its documented **insertion-order** map/set encoding instead of adopting
  canonical sorting (corpus inputs are pre-sorted, so every required vector
  passes); `nil` is the none sentinel so `some(none)` is not representable;
  non-zero option flags decode as some; builders do not resolve
  constant-pubkey default accounts; scalar enums decode as raw Integers; and
  generic (non-32-byte) base58 round-trips are skipped because base58 is only
  exposed through `Pubkey` (the invalid-character error vectors still run
  through `Pubkey.from_base58`).

```sh
ruby e2e/conformance_runner.rb
```

### Code coverage

Both coverage gates run from the test scripts above and fail below their
thresholds:

- **TypeScript (renderer source):** `pnpm test:unit` runs vitest with
  `@vitest/coverage-v8` over `src/**` and enforces ≥ 90% lines, statements
  and functions, and ≥ 95% branches (the few uncovered branches are defensive
  fallbacks for node shapes `@codama/nodes` cannot currently produce).
- **Ruby (generated output):** `ruby e2e/coverage.rb` uses Ruby's stdlib
  `coverage` library (no gems) to run the conformance vectors, the smoke
  tests and a set of runtime API exercises under line coverage, then enforces
  ≥ 90% lines on every generated `shared/` runtime file (~99.6% aggregate at
  the time of writing) and reports the full generated tree as an
  informational number (the tree includes instruction/type files of fixture
  IDLs that no test exercises by design). It skips gracefully when the
  conformance corpus is missing.
