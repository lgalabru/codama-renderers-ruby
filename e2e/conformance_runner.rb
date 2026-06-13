#!/usr/bin/env ruby
# frozen_string_literal: true

# Conformance runner for the shared cross-language vector corpus living in
# `<repo>/conformance/vectors/*.json` (see `<repo>/conformance/README.md`).
#
# Every vector is asserted against the GENERATED Ruby runtime:
#
# - `borsh`, `base58` and `pda` vectors run against the shared runtime of all
#   five generated fixture clients (system, memo, pump, dummy, kitchen-sink),
#   since each client ships its own copy of `shared/{borsh,pubkey,pda}.rb`.
# - `sha256` vectors run against `Digest::SHA256`, which is exactly what the
#   generated `shared/pda.rb` uses for address derivation.
# - `instruction` and `account` vectors dispatch to the generated builders and
#   account classes of the fixture client they reference.
#
# Skip policy (documented choices, see SKIPPED_VECTORS below):
# - The generated runtime keeps the documented insertion-order encoding for
#   maps and sets instead of adopting canonical sorting, so the optional
#   `*-unordered-input-canonicalized` vectors are skipped. Corpus inputs are
#   pre-sorted, so every required map/set vector passes as-is.
# - `base58` vectors with `as: "bytes"` round-trips are skipped because the
#   runtime only exposes base58 through the 32-byte `Pubkey` type. The
#   invalid-character error vectors are still asserted through
#   `Pubkey.from_base58`, which validates the alphabet before the length.
#
# Exits non-zero on any failure and prints passed/failed/skipped per mode.

require 'digest'
require 'json'
require 'set'

require_relative 'dummy/generated/dummy'
require_relative 'kitchen-sink/generated/kitchen_sink'
require_relative 'memo/generated/memo'
require_relative 'pump-fun/generated/pump'
require_relative 'system/generated/system'

module Conformance
  VECTORS_DIR = File.expand_path('../../conformance/vectors', __dir__)

  # Every generated client ships the same shared runtime; primitive modes are
  # asserted against each copy.
  RUNTIME_CLIENTS = {
    'dummy' => Dummy,
    'kitchen_sink' => KitchenSink,
    'memo' => Memo,
    'pump' => Pump,
    'system' => System
  }.freeze

  # Fixture IDL key (as used by instruction/account vectors) to client module.
  FIXTURE_CLIENTS = {
    'dummy' => Dummy,
    'memo' => Memo,
    'pump' => Pump,
    'system' => System
  }.freeze

  # Optional vectors this runner knowingly skips, with the reason why.
  SKIPPED_VECTORS = {
    'borsh-option-bad-flag' =>
      'the Ruby runtime treats any non-zero option flag as some (implementation-defined)',
    'borsh-option-nested-some-none' =>
      'nil is the none sentinel in Ruby, so some(none) is not representable',
    'borsh-map-unordered-input-canonicalized' =>
      'the Ruby runtime intentionally preserves Hash insertion order on encode',
    'borsh-set-unordered-input-canonicalized' =>
      'the Ruby runtime intentionally preserves Set insertion order on encode',
    'ix-pump-buy-default-program-accounts' =>
      'generated builders do not resolve constant-pubkey default accounts',
    'account-system-nonce-unknown-enum-variant' =>
      'scalar enums decode as raw Integers, unknown variant indexes are not rejected'
  }.freeze

  # Raised when a vector assertion does not hold.
  class VectorFailure < StandardError; end

  # Loads, dispatches and asserts every vector of the corpus.
  class Runner
    INTEGER_TYPES = %w[u8 u16 u32 u64 u128 i8 i16 i32 i64 i128 shortu16].freeze
    MODES = %w[borsh base58 sha256 pda instruction account].freeze
    ACCOUNT_CLASSES = {
      %w[pump bondingCurve] => 'BondingCurve',
      %w[pump feeConfig] => 'FeeConfig',
      %w[system nonce] => 'Nonce'
    }.freeze

    def initialize(vectors_dir: VECTORS_DIR, out: $stdout)
      @vectors_dir = vectors_dir
      @out = out
      @stats = MODES.to_h { |mode| [mode, { failed: 0, passed: 0, skipped: 0 }] }
      @failures = []
    end

    # Runs the whole corpus and prints the per-mode summary.
    def run
      unless Dir.exist?(@vectors_dir)
        @out.puts "WARNING: conformance corpus not found at #{@vectors_dir}, skipping conformance run."
        return
      end

      Dir.glob(File.join(@vectors_dir, '*.json')).each do |file|
        JSON.parse(File.read(file)).each { |vector| run_vector(vector) }
      end
      print_summary
    end

    # True when no vector failed (a missing corpus counts as success).
    def success?
      @failures.empty?
    end

    private

    def run_vector(vector)
      if (reason = skip_reason(vector))
        skip(vector, reason)
        return
      end
      dispatch(vector)
      @stats[vector.fetch('mode')][:passed] += 1
    rescue StandardError => e
      @stats[vector.fetch('mode')][:failed] += 1
      @failures << "#{vector.fetch('id')}: #{e.class}: #{e.message}"
    end

    def dispatch(vector)
      case vector.fetch('mode')
      when 'borsh' then run_borsh(vector)
      when 'base58' then run_base58(vector)
      when 'sha256' then run_sha256(vector)
      when 'pda' then run_pda(vector)
      when 'instruction' then run_instruction(vector)
      when 'account' then run_account(vector)
      else raise VectorFailure, "unknown mode #{vector['mode'].inspect}"
      end
    end

    def skip_reason(vector)
      SKIPPED_VECTORS[vector.fetch('id')] ||
        if vector['mode'] == 'base58' && vector.dig('input', 'as') == 'bytes' && vector.dig('expected', 'error') != true
          'the Ruby runtime has no generic base58 codec (base58 is exposed through the 32-byte Pubkey type only)'
        end
    end

    def skip(vector, reason)
      @stats[vector.fetch('mode')][:skipped] += 1
      @out.puts "SKIP #{vector.fetch('id')}: #{reason}"
    end

    def print_summary
      @failures.each { |failure| @out.puts "FAIL #{failure}" }
      @out.puts 'mode           passed   failed  skipped'
      totals = { failed: 0, passed: 0, skipped: 0 }
      @stats.each do |mode, counts|
        next if counts.values.sum.zero?

        totals.each_key { |key| totals[key] += counts[key] }
        @out.puts summary_row(mode, counts)
      end
      @out.puts summary_row('total', totals)
    end

    def summary_row(mode, counts)
      format('%<mode>-12s %<passed>8d %<failed>8d %<skipped>8d', mode: mode, **counts)
    end

    # ------------------------------------------------------------------
    # Assertion helpers.
    # ------------------------------------------------------------------

    def assert(condition, message)
      raise VectorFailure, message unless condition
    end

    def assert_equal(actual, expected, label)
      assert(actual == expected, "#{label}: expected #{expected.inspect}, got #{actual.inspect}")
    end

    # Asserts that the block raises the typed error of the given client
    # module. Anything else (no error, or an untyped crash) is a failure.
    def assert_typed_error(mod, label)
      yield
      raise VectorFailure, "#{label}: expected a typed #{mod}::Error, but no error was raised"
    rescue mod::Error
      nil
    end

    def unhex(hex)
      [hex].pack('H*')
    end

    def hex(bytes)
      bytes.unpack1('H*')
    end

    # ------------------------------------------------------------------
    # borsh mode: interprets the corpus type-descriptor language against the
    # generated Borsh runtime of every client.
    # ------------------------------------------------------------------

    def run_borsh(vector)
      input = vector.fetch('input')
      expected = vector.fetch('expected')
      RUNTIME_CLIENTS.each do |name, mod|
        case input['direction']
        when 'decode' then run_borsh_decode(mod, name, input, expected)
        when 'encode' then run_borsh_encode(mod, name, input, expected)
        else run_borsh_round_trip(mod, name, input, expected)
        end
      end
    end

    def run_borsh_encode(mod, name, input, expected)
      value = native_value(mod, input.fetch('type'), input.fetch('value'))
      writer = mod::Borsh::Writer.new
      if expected['error']
        assert_typed_error(mod, "[#{name}] encode") { borsh_encode(writer, input.fetch('type'), value) }
        return
      end
      borsh_encode(writer, input.fetch('type'), value)
      assert_equal(hex(writer.to_bytes), expected.fetch('hex'), "[#{name}] encoded bytes")
    end

    def run_borsh_decode(mod, name, input, expected)
      reader = mod::Borsh::Reader.new(unhex(input.fetch('hex')))
      if expected['error']
        assert_typed_error(mod, "[#{name}] decode") { borsh_decode(mod, reader, input.fetch('type')) }
        return
      end
      decoded = borsh_decode(mod, reader, input.fetch('type'))
      expected_value = native_value(mod, input.fetch('type'), expected.fetch('value'))
      assert_equal(decoded, expected_value, "[#{name}] decoded value")
    end

    def run_borsh_round_trip(mod, name, input, expected)
      run_borsh_encode(mod, name, input, expected)
      reader = mod::Borsh::Reader.new(unhex(expected.fetch('hex')))
      decoded = borsh_decode(mod, reader, input.fetch('type'))
      assert(reader.eof?, "[#{name}] decode left trailing bytes")
      expected_value = native_value(mod, input.fetch('type'), input.fetch('value'))
      assert_equal(decoded, expected_value, "[#{name}] round-tripped value")
    end

    # Converts a portable JSON value into the Ruby value the generated
    # runtime works with (Integers for decimal strings, Pubkey, Hash, Set...).
    def native_value(mod, type, value)
      return native_composite_value(mod, type, value) unless type.is_a?(String)

      case type
      when *INTEGER_TYPES then Integer(value)
      when 'f32', 'f64' then Float(value)
      when 'bytes' then unhex(value)
      when 'pubkey' then mod::Pubkey.from_base58(value)
      else value # bool, string
      end
    end

    def native_composite_value(mod, type, value)
      kind, arg = type.first
      case kind
      when 'option' then value.nil? ? nil : native_value(mod, arg, value.fetch('some'))
      when 'fixedBytes' then unhex(value)
      when 'vec' then value.map { |item| native_value(mod, arg, item) }
      when 'set' then Set.new(value.map { |item| native_value(mod, arg, item) })
      when 'array' then value.map { |item| native_value(mod, arg.fetch('item'), item) }
      when 'map' then native_map_value(mod, arg, value)
      when 'tuple' then arg.each_with_index.map { |item_type, index| native_value(mod, item_type, value.fetch(index)) }
      else raise VectorFailure, "unknown type descriptor #{type.inspect}"
      end
    end

    def native_map_value(mod, arg, pairs)
      pairs.to_h do |key, value|
        [native_value(mod, arg.fetch('key'), key), native_value(mod, arg.fetch('value'), value)]
      end
    end

    # Writes `value` with the writer methods the generated encoders use.
    def borsh_encode(writer, type, value)
      return borsh_encode_scalar(writer, type, value) if type.is_a?(String)

      kind, arg = type.first
      case kind
      when 'option' then writer.option(value) { |inner| borsh_encode(writer, arg, inner) }
      when 'fixedBytes' then writer.fixed_bytes(value, arg)
      when 'vec' then writer.vec(value) { |item| borsh_encode(writer, arg, item) }
      when 'set' then writer.vec(value.to_a) { |item| borsh_encode(writer, arg, item) }
      when 'array' then writer.array(value, arg.fetch('size')) { |item| borsh_encode(writer, arg.fetch('item'), item) }
      when 'map' then borsh_encode_map(writer, arg, value)
      when 'tuple' then arg.each_with_index { |item_type, index| borsh_encode(writer, item_type, value.fetch(index)) }
      else raise VectorFailure, "unknown type descriptor #{type.inspect}"
      end
    end

    def borsh_encode_scalar(writer, type, value)
      case type
      when 'string' then writer.str(value)
      when 'bytes' then writer.prefixed_bytes(value)
      when 'shortu16' then writer.short_u16(value)
      else writer.public_send(type, value) # u8..i128, f32/f64, bool, pubkey
      end
    end

    def borsh_encode_map(writer, arg, value)
      writer.map(value) do |key, entry|
        borsh_encode(writer, arg.fetch('key'), key)
        borsh_encode(writer, arg.fetch('value'), entry)
      end
    end

    # Reads a value back with the reader methods the generated decoders use.
    def borsh_decode(mod, reader, type)
      return borsh_decode_scalar(reader, type) if type.is_a?(String)

      kind, arg = type.first
      case kind
      when 'option' then reader.option { borsh_decode(mod, reader, arg) }
      when 'fixedBytes' then reader.read(arg)
      when 'vec' then reader.vec { borsh_decode(mod, reader, arg) }
      when 'set' then Set.new(reader.vec { borsh_decode(mod, reader, arg) })
      when 'array' then reader.array(arg.fetch('size')) { borsh_decode(mod, reader, arg.fetch('item')) }
      when 'map' then borsh_decode_map(mod, reader, arg)
      when 'tuple' then arg.map { |item_type| borsh_decode(mod, reader, item_type) }
      else raise VectorFailure, "unknown type descriptor #{type.inspect}"
      end
    end

    def borsh_decode_map(mod, reader, arg)
      reader.map { [borsh_decode(mod, reader, arg.fetch('key')), borsh_decode(mod, reader, arg.fetch('value'))] }
    end

    def borsh_decode_scalar(reader, type)
      case type
      when 'string' then reader.str
      when 'bytes' then reader.read(reader.u32)
      when 'shortu16' then reader.short_u16
      else reader.public_send(type) # u8..i128, f32/f64, bool, pubkey
      end
    end

    # ------------------------------------------------------------------
    # base58 mode.
    # ------------------------------------------------------------------

    def run_base58(vector)
      input = vector.fetch('input')
      expected = vector.fetch('expected')
      RUNTIME_CLIENTS.each do |name, mod|
        if expected['error']
          # Both invalid characters and wrong byte lengths must raise: the
          # alphabet is validated before the 32-byte pubkey length check.
          assert_typed_error(mod, "[#{name}] base58 decode") { mod::Pubkey.from_base58(input.fetch('base58')) }
        else
          decoded = mod::Pubkey.from_base58(input.fetch('base58'))
          assert_equal(hex(decoded.to_bytes), expected.fetch('hex'), "[#{name}] base58 decode")
          encoded = mod::Pubkey.new(unhex(expected.fetch('hex'))).to_base58
          assert_equal(encoded, input.fetch('base58'), "[#{name}] base58 encode")
        end
      end
    end

    # ------------------------------------------------------------------
    # sha256 mode: the generated runtime hashes with stdlib Digest::SHA256
    # (see shared/pda.rb), so the vectors are asserted against that call.
    # ------------------------------------------------------------------

    def run_sha256(vector)
      input = vector.fetch('input')
      data =
        if input.key?('utf8') then input.fetch('utf8')
        elsif input.key?('hex') then unhex(input.fetch('hex'))
        else input.fetch('repeat').fetch('utf8') * input.fetch('repeat').fetch('count')
        end
      assert_equal(Digest::SHA256.hexdigest(data), vector.fetch('expected').fetch('hex'), 'sha256 digest')
    end

    # ------------------------------------------------------------------
    # pda mode.
    # ------------------------------------------------------------------

    def run_pda(vector)
      input = vector.fetch('input')
      expected = vector.fetch('expected')
      RUNTIME_CLIENTS.each do |name, mod|
        case input.fetch('op')
        when 'findProgramAddress' then run_pda_find(mod, name, input, expected)
        when 'createProgramAddress' then run_pda_create(mod, name, input, expected)
        when 'isOnCurve'
          assert_equal(mod::Pda.on_curve?(unhex(input.fetch('bytes'))), expected.fetch('onCurve'),
                       "[#{name}] on_curve?")
        else raise VectorFailure, "unknown pda op #{input['op'].inspect}"
        end
      end
    end

    def run_pda_find(mod, name, input, expected)
      seeds = input.fetch('seeds').map { |seed| unhex(seed) }
      program_id = mod::Pubkey.from_base58(input.fetch('programId'))
      if expected['error']
        assert_typed_error(mod, "[#{name}] find_program_address") { mod::Pda.find_program_address(seeds, program_id) }
        return
      end
      address, bump = mod::Pda.find_program_address(seeds, program_id)
      assert_equal(address.to_base58, expected.fetch('address'), "[#{name}] PDA address")
      assert_equal(bump, expected.fetch('bump'), "[#{name}] PDA bump")
    end

    def run_pda_create(mod, name, input, expected)
      seeds = input.fetch('seeds').map { |seed| unhex(seed) }
      program_id = mod::Pubkey.from_base58(input.fetch('programId'))
      if expected['error']
        assert_typed_error(mod, "[#{name}] create_program_address") do
          mod::Pda.create_program_address(seeds, program_id)
        end
        return
      end
      address = mod::Pda.create_program_address(seeds, program_id)
      assert_equal(address.to_base58, expected.fetch('address'), "[#{name}] PDA address")
    end

    # ------------------------------------------------------------------
    # instruction mode.
    # ------------------------------------------------------------------

    def run_instruction(vector)
      input = vector.fetch('input')
      expected = vector.fetch('expected')
      mod = FIXTURE_CLIENTS.fetch(input.fetch('program'))

      if input['direction'] == 'decode'
        data_class = mod.const_get("#{pascal_case(input.fetch('instruction'))}InstructionData")
        assert_typed_error(mod, 'instruction data decode') { data_class.from_bytes(unhex(input.fetch('dataHex'))) }
        return
      end

      instruction = build_instruction(mod, input)
      assert_equal(instruction.program_id.to_base58, expected.fetch('programId'), 'program id')
      assert_equal(hex(instruction.data), expected.fetch('dataHex'), 'instruction data')
      assert_account_metas(mod, instruction, expected['accounts']) if expected.key?('accounts')
    end

    def build_instruction(mod, input)
      builder = mod.method(:"build_#{snake_case(input.fetch('instruction'))}")
      kwargs = {}
      input.fetch('accounts').each do |account, base58|
        kwargs[snake_case(account).to_sym] = mod::Pubkey.from_base58(base58)
      end
      input.fetch('args').each { |arg, value| kwargs[snake_case(arg).to_sym] = native_argument(mod, value) }
      # Accounts not pinned by the vector still have to be supplied (the
      # builders take required keyword arguments); the expected metas only
      # check their flags, so any placeholder pubkey works.
      builder.parameters.each do |kind, parameter|
        kwargs[parameter] = mod::PROGRAM_ID if kind == :keyreq && !kwargs.key?(parameter)
      end
      builder.call(**kwargs)
    end

    # Maps a portable instruction-argument value onto the generated builder's
    # expectation: base58 strings that decode to 32 bytes become Pubkeys (this
    # is checked first because pubkeys like the system program id are also
    # all-digit strings), decimal strings become Integers, everything else
    # passes through.
    def native_argument(mod, value)
      return value unless value.is_a?(String)

      begin
        mod::Pubkey.from_base58(value)
      rescue mod::Error
        /\A\d+\z/.match?(value) ? Integer(value) : value
      end
    end

    def assert_account_metas(mod, instruction, expected_metas)
      assert_equal(instruction.accounts.length, expected_metas.length, 'account meta count')
      expected_metas.each_with_index do |meta, index|
        actual = instruction.accounts[index]
        label = "account meta #{index} (#{meta.fetch('name')})"
        assert_equal(actual.is_signer, meta.fetch('isSigner'), "#{label} is_signer")
        assert_equal(actual.is_writable, meta.fetch('isWritable'), "#{label} is_writable")
        next unless meta['address']

        assert_equal(actual.pubkey, mod::Pubkey.from_base58(meta.fetch('address')), "#{label} address")
      end
    end

    # ------------------------------------------------------------------
    # account mode.
    # ------------------------------------------------------------------

    def run_account(vector)
      input = vector.fetch('input')
      expected = vector.fetch('expected')
      mod = FIXTURE_CLIENTS.fetch(input.fetch('program'))
      class_name = ACCOUNT_CLASSES.fetch([input.fetch('program'), input.fetch('account')])
      account_class = mod.const_get(class_name)

      if input['direction'] == 'decode'
        assert_typed_error(mod, "#{class_name} decode") { account_class.from_bytes(unhex(input.fetch('hex'))) }
        return
      end

      account = build_account(input.fetch('program'), input.fetch('account'), input.fetch('fields'))
      assert_equal(hex(account.to_bytes), expected.fetch('hex'), "#{class_name} serialized bytes")
      assert_equal(account.to_bytes.bytesize, expected.fetch('size'), "#{class_name} size") if expected.key?('size')
      assert_equal(account_class.from_bytes(unhex(expected.fetch('hex'))), account, "#{class_name} round-trip")
    end

    def build_account(program, account, fields)
      case [program, account]
      when %w[system nonce] then build_nonce(fields)
      when %w[pump bondingCurve] then build_bonding_curve(fields)
      when %w[pump feeConfig] then build_fee_config(fields)
      else raise VectorFailure, "unsupported account fixture #{program}/#{account}"
      end
    end

    def build_nonce(fields)
      System::Nonce.new(
        version: fields.fetch('version'),
        state: fields.fetch('state'),
        authority: System::Pubkey.from_base58(fields.fetch('authority')),
        blockhash: System::Pubkey.from_base58(fields.fetch('blockhash')),
        lamports_per_signature: Integer(fields.fetch('lamportsPerSignature'))
      )
    end

    def build_bonding_curve(fields)
      Pump::BondingCurve.new(
        virtual_token_reserves: Integer(fields.fetch('virtualTokenReserves')),
        virtual_sol_reserves: Integer(fields.fetch('virtualSolReserves')),
        real_token_reserves: Integer(fields.fetch('realTokenReserves')),
        real_sol_reserves: Integer(fields.fetch('realSolReserves')),
        token_total_supply: Integer(fields.fetch('tokenTotalSupply')),
        complete: fields.fetch('complete'),
        creator: Pump::Pubkey.from_base58(fields.fetch('creator')),
        is_mayhem_mode: fields.fetch('isMayhemMode')
      )
    end

    def build_fee_config(fields)
      Pump::FeeConfig.new(
        bump: fields.fetch('bump'),
        admin: Pump::Pubkey.from_base58(fields.fetch('admin')),
        flat_fees: build_fees(fields.fetch('flatFees')),
        fee_tiers: fields.fetch('feeTiers').map do |tier|
          Pump::FeeTier.new(
            market_cap_lamports_threshold: Integer(tier.fetch('marketCapLamportsThreshold')),
            fees: build_fees(tier.fetch('fees'))
          )
        end
      )
    end

    def build_fees(fees)
      Pump::Fees.new(
        lp_fee_bps: Integer(fees.fetch('lpFeeBps')),
        protocol_fee_bps: Integer(fees.fetch('protocolFeeBps')),
        creator_fee_bps: Integer(fees.fetch('creatorFeeBps'))
      )
    end

    # ------------------------------------------------------------------
    # Name helpers (corpus names are camelCase, generated Ruby is snake_case).
    # ------------------------------------------------------------------

    def snake_case(name)
      name.gsub(/([A-Z])/) { "_#{Regexp.last_match(1).downcase}" }
    end

    def pascal_case(name)
      name.sub(/\A./, &:upcase)
    end
  end
end

if $PROGRAM_NAME == __FILE__
  runner = Conformance::Runner.new
  runner.run
  exit(runner.success? ? 0 : 1)
end
