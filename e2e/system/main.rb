# frozen_string_literal: true

# Smoke test for the generated `system` Ruby client.
require_relative 'generated/system'

def assert(condition, message)
  raise "ASSERTION FAILED: #{message}" unless condition
end

# ------------------------------------------------------------------
# 1. Base58 round-trips.
# ------------------------------------------------------------------
system_program = System::Pubkey.from_base58('11111111111111111111111111111111')
assert(system_program.to_bytes == ("\x00" * 32).b, 'system program id is 32 zero bytes')
assert(system_program.to_base58 == '11111111111111111111111111111111', 'base58 round-trip of the system program id')
assert(system_program == System::PROGRAM_ID, 'PROGRAM_ID constant matches')
assert(system_program.eql?(System::PROGRAM_ID), 'Pubkey#eql? matches')
assert(system_program.hash == System::PROGRAM_ID.hash, 'Pubkey#hash matches')

# Invalid pubkeys raise the program's base error, prefixed for grepping.
begin
  System::Pubkey.from_base58('l0l')
  assert(false, 'invalid base58 must raise')
rescue System::Error => e
  assert(e.message.start_with?('system: '), 'pubkey errors carry the program name prefix')
end

owner = System::Pubkey.from_base58('GJRYBLa6XpfswT1AN5tpGp8NHtUirwAdTPdSYXsW9L3S')
assert(System::Pubkey.new(owner.to_bytes).to_base58 == 'GJRYBLa6XpfswT1AN5tpGp8NHtUirwAdTPdSYXsW9L3S',
       'base58 encode/decode round-trip')

# ------------------------------------------------------------------
# 2. transfer_sol instruction: data bytes and account metas.
# ------------------------------------------------------------------
destination = System::Pubkey.from_base58('So11111111111111111111111111111111111111112')
amount = 1_234_567_890
ix = System.build_transfer_sol(source: owner, destination: destination, amount: amount)

expected_data = ([2].pack('V') + [amount].pack('Q<')).b
assert(ix.data == expected_data, 'transfer_sol data is [2,0,0,0] + u64 LE amount')
assert(ix.data.bytes[0, 4] == [2, 0, 0, 0], 'transfer_sol u32 discriminator is 2')
assert(System::TRANSFER_SOL_DISCRIMINATOR == 2, 'discriminator constant')
assert(ix.program_id == System::PROGRAM_ID, 'instruction program id')
assert(ix.accounts.length == 2, 'two account metas')
assert(ix.accounts[0] == System::AccountMeta.new(pubkey: owner, is_signer: true, is_writable: true),
       'source meta is writable signer')
assert(ix.accounts[1] == System::AccountMeta.new(pubkey: destination, is_signer: false, is_writable: true),
       'destination meta is writable non-signer')

# Round-trip the instruction data class.
data = System::TransferSolInstructionData.new(amount: amount)
assert(System::TransferSolInstructionData.from_bytes(data.to_bytes) == data, 'instruction data round-trip')

# ------------------------------------------------------------------
# 3. Nonce account round-trip (struct + scalar enums with u32 size).
# ------------------------------------------------------------------
nonce = System::Nonce.new(
  version: System::NonceVersion::CURRENT,
  state: System::NonceState::INITIALIZED,
  authority: owner,
  blockhash: destination,
  lamports_per_signature: 5000
)
bytes = nonce.to_bytes
assert(bytes.bytesize == System::Nonce::SIZE, "serialized nonce is #{System::Nonce::SIZE} bytes")
assert(bytes.bytes[0, 8] == [1, 0, 0, 0, 1, 0, 0, 0], 'u32-backed enums encoded little-endian')
decoded = System::Nonce.from_bytes(bytes)
assert(decoded == nonce, 'nonce account round-trip equality')
assert(decoded.authority.to_base58 == owner.to_base58, 'nonce authority round-trips')

# create_account_with_seed exercises strings and optional handling.
ix2 = System.build_create_account_with_seed(
  payer: owner,
  new_account: destination,
  base_account: owner,
  base: owner,
  seed: 'hello',
  amount: 42,
  space: 165,
  program_address: System::PROGRAM_ID
)
reader = System::Borsh::Reader.new(ix2.data)
assert(reader.u32 == 3, 'create_account_with_seed discriminator is 3')
assert(reader.pubkey == owner, 'base pubkey encoded')
assert(reader.str == 'hello', 'seed string is u32-prefixed')
assert(reader.u64 == 42, 'amount encoded')

# ------------------------------------------------------------------
# 4. PDA derivation against vectors generated with @solana/web3.js.
# ------------------------------------------------------------------
token_program = System::Pubkey.from_base58('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
ata_program = System::Pubkey.from_base58('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
mint = System::Pubkey.from_base58('So11111111111111111111111111111111111111112')

# Vector 1: ["vault", owner] / system program -> bump 255.
address, bump = System::Pda.find_program_address(['vault', owner.to_bytes], System::PROGRAM_ID)
assert(address.to_base58 == '7FTcQzuHk9kRD8DHzSRk1TQdrFXLxtKaMghEGLoYZWZU', 'PDA vector 1 address')
assert(bump == 255, 'PDA vector 1 bump')

# Vector 2: ["vault1", owner] / token program -> bump 253 (exercises the bump loop).
address, bump = System::Pda.find_program_address(['vault1', owner.to_bytes], token_program)
assert(address.to_base58 == 'FBzBWN9bWEKMxzTKNnT52ZDrSL3aAb8Z41fzRPSK7V11', 'PDA vector 2 address')
assert(bump == 253, 'PDA vector 2 bump')

# Vector 3: associated token account derivation.
address, bump = System::Pda.find_program_address(
  [owner.to_bytes, token_program.to_bytes, mint.to_bytes],
  ata_program
)
assert(address.to_base58 == 'CPXWnhCPGCnyJJw8ZxABpB88n8LjqUgzLv8R7kor9xgT', 'PDA vector 3 address')
assert(bump == 255, 'PDA vector 3 bump')

# create_program_address must match the found address when given the bump.
direct = System::Pda.create_program_address(['vault1', owner.to_bytes, 253.chr], token_program)
assert(direct.to_base58 == 'FBzBWN9bWEKMxzTKNnT52ZDrSL3aAb8Z41fzRPSK7V11', 'create_program_address with bump')

# On-curve checks (verified against @solana/web3.js PublicKey.isOnCurve).
assert(System::Pda.on_curve?(system_program.to_bytes), 'system program id is on the curve')
assert(System::Pda.on_curve?(owner.to_bytes), 'wallet key is on the curve')
assert(!System::Pda.on_curve?(address.to_bytes), 'derived PDA is off the curve')

puts 'system smoke test: OK'
