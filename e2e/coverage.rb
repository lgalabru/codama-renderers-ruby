#!/usr/bin/env ruby
# frozen_string_literal: true

# Line-coverage harness for the GENERATED Ruby clients, built on Ruby's
# stdlib `coverage` library (no gems).
#
# It starts `Coverage.start(lines: true)`, loads the five generated fixture
# clients, runs the conformance runner against them, replays the e2e smoke
# tests and finally exercises the remaining public runtime API (writer/reader
# conveniences, Pubkey/AccountMeta/Instruction value-object methods, error
# lookups) so the report reflects the whole shared runtime.
#
# It then reports per-file line coverage over the generated output and fails
# when any `shared/` runtime file drops below SHARED_MINIMUM_PERCENT. The full
# generated tree is reported as well (informational: it includes instruction
# and type files of fixture IDLs that no test exercises by design).
#
# Skips gracefully (exit 0) when the conformance corpus is missing, since the
# corpus drives most of the runtime coverage.

CORPUS_DIR = File.expand_path('../../conformance/vectors', __dir__)
unless Dir.exist?(CORPUS_DIR)
  warn "WARNING: conformance corpus not found at #{CORPUS_DIR}, skipping the generated-code coverage check."
  exit 0
end

require 'coverage'
Coverage.start(lines: true)

# Everything required from here on is tracked, including the five generated
# clients pulled in by the conformance runner.
require_relative 'conformance_runner'

# Exercises the parts of the generated runtime API that neither the
# conformance vectors nor the smoke tests reach (mostly convenience readers,
# error branches and value-object protocols). Every assertion is real: a
# regression here is a test failure, not just a coverage drop.
module RuntimeExercises
  def self.assert(condition, message)
    raise "RUNTIME EXERCISE FAILED: #{message}" unless condition
  end

  def self.run(mod)
    exercise_writer(mod)
    exercise_reader(mod)
    exercise_pubkey(mod)
    exercise_pda(mod)
    exercise_program_classes(mod)
    exercise_program_errors(mod)
  end

  def self.exercise_writer(mod)
    writer = mod::Borsh::Writer.new
    writer.raw('ab').fixed_str('cd', 2).prefixed_bytes('ef', :u16).str('gh', :u8)
    assert(writer.to_bytes == "abcd\x02\x00ef\x02gh".b, "#{mod} writer byte-level methods")
    assert(writer.to_s == writer.to_bytes, "#{mod} Writer#to_s aliases to_bytes")

    map_writer = mod::Borsh::Writer.new
    map_writer.map({ 1 => 2 }, format: nil, expected: 1) do |key, value|
      map_writer.u8(key)
      map_writer.u8(value)
    end
    assert(map_writer.to_bytes == "\x01\x02".b, "#{mod} fixed-count map omits the length prefix")

    expect_error(mod, 'fixed_str length mismatch') { mod::Borsh::Writer.new.fixed_str('abc', 2) }
    expect_error(mod, 'array size mismatch') do
      mod::Borsh::Writer.new.array([1, 2], 3) { |item| writer.u8(item) }
    end
    expect_error(mod, 'map entry-count mismatch') do
      mod::Borsh::Writer.new.map({ 1 => 2 }, expected: 2) { |key, _value| writer.u8(key) }
    end
    expect_error(mod, 'u8 out of range') { mod::Borsh::Writer.new.u8(256) }
    expect_error(mod, 'i8 out of range') { mod::Borsh::Writer.new.i8(-129) }
    expect_error(mod, 'short_u16 out of range') { mod::Borsh::Writer.new.short_u16(0x10000) }
  end

  def self.exercise_reader(mod)
    reader = mod::Borsh::Reader.new("\x01rest".b)
    assert(reader.remaining == 5, "#{mod} Reader#remaining")
    assert(reader.u8 == 1 && reader.remainder == 'rest'.b, "#{mod} Reader#remainder")
    assert(reader.eof?, "#{mod} Reader#eof? after remainder")

    assert(mod::Borsh::Reader.new('memo'.b).remainder_str == 'memo', "#{mod} Reader#remainder_str")
    items = mod::Borsh::Reader.new("\x01\x02\x03".b)
    assert(items.until_eof { items.u8 } == [1, 2, 3], "#{mod} Reader#until_eof values")
  end

  def self.exercise_pubkey(mod)
    pubkey = mod::Pubkey.from_base58('So11111111111111111111111111111111111111112')
    assert(pubkey.to_s == 'So11111111111111111111111111111111111111112', "#{mod} Pubkey#to_s")
    assert(pubkey.inspect.include?('So111'), "#{mod} Pubkey#inspect")
    assert(pubkey != 'not a pubkey', "#{mod} Pubkey equality against foreign types")
    assert(pubkey.eql?(mod::Pubkey.new(pubkey.to_bytes)), "#{mod} Pubkey#eql?")
    assert(pubkey.hash == mod::Pubkey.new(pubkey.to_bytes).hash, "#{mod} Pubkey#hash")
    expect_error(mod, 'Pubkey wrong length') { mod::Pubkey.new('too short') }
  end

  def self.exercise_pda(mod)
    assert(!mod::Pda.on_curve?('short'), "#{mod} on_curve? rejects non-32-byte input")
  end

  def self.exercise_program_classes(mod)
    pubkey = mod::PROGRAM_ID
    assert(mod::PROGRAM_NAME.is_a?(String), "#{mod} PROGRAM_NAME")

    meta = mod::AccountMeta.new(pubkey: pubkey, is_signer: true, is_writable: false)
    assert(mod::AccountMeta.from(meta).equal?(meta), "#{mod} AccountMeta.from passes metas through")
    wrapped = mod::AccountMeta.from(pubkey, is_signer: true)
    assert(wrapped == meta && wrapped.eql?(meta) && wrapped.hash == meta.hash, "#{mod} AccountMeta value object")
    assert(mod::AccountMeta.optional(nil) == mod::AccountMeta.new(pubkey: pubkey),
           "#{mod} AccountMeta.optional placeholder")
    assert(mod::AccountMeta.optional(pubkey, is_writable: true).is_writable, "#{mod} AccountMeta.optional flags")

    instruction = mod::Instruction.new(program_id: pubkey, accounts: [meta], data: 'data'.b)
    same = mod::Instruction.new(program_id: pubkey, accounts: [meta], data: 'data'.b)
    assert(instruction == same && instruction.eql?(same) && instruction.hash == same.hash,
           "#{mod} Instruction value object")
    assert(instruction.accounts.frozen? && instruction.data.frozen?, "#{mod} Instruction freezes its parts")
  end

  def self.exercise_program_errors(mod)
    return unless mod.const_defined?(:Errors)

    code = mod::Errors::MESSAGES.keys.first
    error = mod::Errors.from_code(code)
    assert(error.code == code && error.message == mod::Errors.message(code), "#{mod} Errors.from_code")
    unknown = mod::Errors.from_code(-1)
    assert(unknown.message.include?('-1') && mod::Errors.message(-1).nil?, "#{mod} unknown error code")
  end

  def self.expect_error(mod, label)
    yield
    raise "RUNTIME EXERCISE FAILED: #{label} should raise #{mod}::Error"
  rescue mod::Error
    nil
  end
end

# ----------------------------------------------------------------------
# 1. Conformance vectors.
# ----------------------------------------------------------------------
runner = Conformance::Runner.new
runner.run
conformance_ok = runner.success?

# ----------------------------------------------------------------------
# 2. Smoke tests (same assertions as `ruby e2e/<project>/main.rb`).
# ----------------------------------------------------------------------
%w[system memo pump-fun kitchen-sink].each { |project| load File.expand_path("#{project}/main.rb", __dir__) }

# ----------------------------------------------------------------------
# 3. Runtime API exercises for every generated client.
# ----------------------------------------------------------------------
Conformance::RUNTIME_CLIENTS.each_value { |mod| RuntimeExercises.run(mod) }

# ----------------------------------------------------------------------
# 4. Report per-file line coverage over the generated output.
# ----------------------------------------------------------------------
SHARED_MINIMUM_PERCENT = 90.0
e2e_root = "#{File.expand_path(__dir__)}/"

percent = ->(covered, total) { total.zero? ? 100.0 : (covered * 100.0 / total) }
row = lambda do |label, covered, relevant|
  format('  %<label>-55s %<pct>6.2f%% (%<covered>d/%<relevant>d)',
         label: label, pct: percent.call(covered, relevant), covered: covered, relevant: relevant)
end
files = Coverage.result.filter_map do |path, data|
  next unless path.start_with?(e2e_root) && path.include?('/generated/')

  lines = data[:lines]
  relevant = lines.count { |hits| !hits.nil? }
  covered = lines.count { |hits| hits&.positive? }
  { covered: covered, path: path.delete_prefix(e2e_root), relevant: relevant }
end

shared_files, other_files = files.partition { |file| file[:path].include?('/shared/') }
shared_files.sort_by! { |file| file[:path] }

puts
puts 'Generated-code line coverage (Ruby stdlib Coverage):'
failures = []
shared_files.each do |file|
  pct = percent.call(file[:covered], file[:relevant])
  puts row.call(file[:path], file[:covered], file[:relevant])
  next if pct >= SHARED_MINIMUM_PERCENT

  failures << "#{file[:path]} is at #{pct.round(2)}% (minimum #{SHARED_MINIMUM_PERCENT}%)"
end

aggregate = lambda do |list, label|
  covered = list.sum { |file| file[:covered] }
  relevant = list.sum { |file| file[:relevant] }
  puts row.call(label, covered, relevant)
  percent.call(covered, relevant)
end

puts
shared_pct = aggregate.call(shared_files, 'shared/ runtime (all 5 clients)')
aggregate.call(files, 'full generated tree')
aggregate.call(other_files, '  └ outside shared/ (informational)')
failures << "aggregate shared/ runtime is at #{shared_pct.round(2)}%" if shared_pct < SHARED_MINIMUM_PERCENT

unless conformance_ok
  warn 'Conformance failures detected (see above).'
  exit 1
end
unless failures.empty?
  failures.each { |failure| warn "COVERAGE FAILURE: #{failure}" }
  exit 1
end
puts "Coverage OK: every generated shared/ file is >= #{SHARED_MINIMUM_PERCENT}% line-covered."
