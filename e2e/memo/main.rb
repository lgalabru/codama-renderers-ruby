# frozen_string_literal: true

# Smoke test for the generated `memo` Ruby client.
require_relative 'generated/memo'

def assert(condition, message)
  raise "ASSERTION FAILED: #{message}" unless condition
end

signer = Memo::Pubkey.from_base58('GJRYBLa6XpfswT1AN5tpGp8NHtUirwAdTPdSYXsW9L3S')

ix = Memo.build_add_memo(memo: 'Hello, Solana!', signers: [signer])
assert(ix.program_id == Memo::PROGRAM_ID, 'memo program id')
assert(ix.program_id.to_base58 == 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'memo program base58')
assert(ix.data == 'Hello, Solana!'.b, 'memo data is the raw utf8 bytes (remainder string)')
assert(ix.accounts.length == 1, 'one remaining-account meta')
assert(ix.accounts[0] == Memo::AccountMeta.new(pubkey: signer, is_signer: true, is_writable: false),
       'remaining account is a non-writable signer')

# Remaining accounts can also be passed as full AccountMeta values.
meta = Memo::AccountMeta.new(pubkey: signer, is_signer: true, is_writable: true)
ix2 = Memo.build_add_memo(memo: 'hi', signers: [meta])
assert(ix2.accounts[0] == meta, 'AccountMeta remaining accounts pass through untouched')

# Data class round-trip.
data = Memo::AddMemoInstructionData.new(memo: 'héllo ✨')
assert(Memo::AddMemoInstructionData.from_bytes(data.to_bytes) == data, 'memo data round-trip with multibyte utf8')

puts 'memo smoke test: OK'
