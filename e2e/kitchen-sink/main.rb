# frozen_string_literal: true

# Smoke test for the generated `kitchen_sink` Ruby client.
# Exercises PDAs, data enums, options, maps, vectors and fixed arrays.
require_relative 'generated/kitchen_sink'

def assert(condition, message)
  raise "ASSERTION FAILED: #{message}" unless condition
end

K = KitchenSink
authority = K::Pubkey.from_base58('GJRYBLa6XpfswT1AN5tpGp8NHtUirwAdTPdSYXsW9L3S')
delegate = K::Pubkey.from_base58('So11111111111111111111111111111111111111112')

# ------------------------------------------------------------------
# 1. PDA helper with constant, variable and programId seeds.
#    Expected values generated with @solana/web3.js findProgramAddressSync.
# ------------------------------------------------------------------
address, bump = K.find_vault_address(authority: authority)
assert(address.to_base58 == 'AFGEaCcV28zRzFKWNUT75ze5jjiriBEFYY9Ze8Gux7FN', 'vault PDA address')
assert(bump == 253, 'vault PDA bump')

# ------------------------------------------------------------------
# 2. Data enum round-trips (empty, struct and tuple variants).
# ------------------------------------------------------------------
[
  K::Mode::Uninitialized.new,
  K::Mode::Active.new(rate: 500, owner: authority),
  K::Mode::Split.new(fields: [3, 9_000_000_000])
].each do |mode|
  decoded = K::Mode.from_bytes(mode.to_bytes)
  assert(decoded == mode, "mode #{mode.class} round-trip")
end
assert(K::Mode::Active::VARIANT_INDEX == 1, 'variant index constant')
assert(K::Mode::Split.new(fields: [1, 2]).to_bytes.bytes == [2, 1, 2, 0, 0, 0, 0, 0, 0, 0], 'tuple variant layout')

# ------------------------------------------------------------------
# 3. Vault account round-trip: option, vec, map, enums, fixed array.
# ------------------------------------------------------------------
vault = K::Vault.new(
  authority: authority,
  balance: 1_000_000,
  delegate: delegate,
  tags: [1, 2, 65_535],
  metadata: { 'name' => 1, 'level' => 99 },
  mode: K::Mode::Active.new(rate: 250, owner: delegate),
  color: K::Color::GREEN,
  fixed_window: [-1, 0, 2_147_483_647]
)
bytes = vault.to_bytes
assert(bytes[0, 8] == K::VAULT_DISCRIMINATOR, 'vault discriminator prefix')
assert(K::Vault.from_bytes(bytes) == vault, 'vault round-trip with delegate')

decoded_vault = K::Vault.from_bytes(bytes)
assert(decoded_vault.eql?(vault) && decoded_vault.hash == vault.hash, 'vault value-object eql?/hash')

vault_no_delegate = K::Vault.new(
  authority: authority,
  balance: 1_000_000,
  delegate: nil,
  tags: [1, 2, 65_535],
  metadata: { 'name' => 1, 'level' => 99 },
  mode: K::Mode::Active.new(rate: 250, owner: delegate),
  color: K::Color::GREEN,
  fixed_window: [-1, 0, 2_147_483_647]
)
assert(K::Vault.from_bytes(vault_no_delegate.to_bytes) == vault_no_delegate, 'vault round-trip with nil delegate')
assert(vault_no_delegate.to_bytes.bytesize == bytes.bytesize - 32, 'none option saves 32 bytes')

# Defensive deserialization: truncated input raises a grep-able Borsh error.
begin
  K::Vault.from_bytes("\x01".b)
  assert(false, 'truncated input must raise')
rescue K::Borsh::Error => e
  assert(e.message.start_with?('kitchen_sink: '), 'borsh errors carry the program name prefix')
end

# ------------------------------------------------------------------
# 4. Instruction with optional account ('either' signer) and optional arg.
# ------------------------------------------------------------------
vault_address, = K.find_vault_address(authority: authority)
ix = K.build_update_vault(
  vault: vault_address,
  authority: authority,
  new_balance: 777,
  mode: K::Mode::Uninitialized.new
)
assert(ix.data.bytes == [7, 777 % 256, 3, 0, 0, 0, 0, 0, 0, 0, 0], 'omitted u8 discriminator + u64 + enum + none')
assert(ix.accounts.length == 3, 'optional account defaults to PROGRAM_ID meta')
assert(ix.accounts[2] == K::AccountMeta.new(pubkey: K::PROGRAM_ID, is_signer: false, is_writable: false),
       'programId strategy for missing optional account')

ix2 = K.build_update_vault(
  vault: vault_address,
  authority: authority,
  payer: delegate,
  new_balance: 1,
  mode: K::Mode::Split.new(fields: [1, 2]),
  memo: 'hello'
)
assert(ix2.accounts[2] == K::AccountMeta.new(pubkey: delegate, is_signer: false, is_writable: true),
       "provided optional account ('either' signer treated as non-signer)")
reader = K::Borsh::Reader.new(ix2.data)
assert(reader.u8 == 7, 'discriminator')
assert(reader.u64 == 1, 'new_balance')
assert(K::Mode.deserialize(reader) == K::Mode::Split.new(fields: [1, 2]), 'mode arg')
assert(reader.option { reader.str } == 'hello', 'some(memo) encoded with flag + u32-prefixed string')
assert(reader.eof?, 'no trailing bytes')

# ------------------------------------------------------------------
# 5. Errors.
# ------------------------------------------------------------------
assert(K::Errors::VAULT_EMPTY == 6001, 'error constant')
assert(K::Errors.message(6000) == "The provided authority isn't valid.", 'error message with quote')

error = K::Errors.from_code(6000)
assert(error.is_a?(K::ProgramError) && error.is_a?(K::Error), 'program errors descend from the base Error')
assert(error.code == 6000 && error.message == K::Errors.message(6000), 'from_code carries code and message')
unknown = K::Errors.from_code(42)
assert(unknown.code == 42 && unknown.message.include?('42'), 'unknown codes still build a ProgramError')

puts 'kitchen-sink smoke test: OK'
