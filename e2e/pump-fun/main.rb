# frozen_string_literal: true

# Smoke test for the generated `pump` (pump-fun) Ruby client.
require_relative 'generated/pump'

def assert(condition, message)
  raise "ASSERTION FAILED: #{message}" unless condition
end

creator = Pump::Pubkey.from_base58('GJRYBLa6XpfswT1AN5tpGp8NHtUirwAdTPdSYXsW9L3S')
admin = Pump::Pubkey.from_base58('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')

# ------------------------------------------------------------------
# 1. Account round-trip with an 8-byte field discriminator.
# ------------------------------------------------------------------
curve = Pump::BondingCurve.new(
  virtual_token_reserves: 1_073_000_000_000_000,
  virtual_sol_reserves: 30_000_000_000,
  real_token_reserves: 793_100_000_000_000,
  real_sol_reserves: 0,
  token_total_supply: 1_000_000_000_000_000,
  complete: false,
  creator: creator,
  is_mayhem_mode: true
)
bytes = curve.to_bytes
assert(bytes.bytesize == Pump::BondingCurve::SIZE, 'bonding curve serializes to SIZE (82) bytes')
assert(bytes[0, 8] == Pump::BONDING_CURVE_DISCRIMINATOR, 'serialization prepends the account discriminator')
assert(Pump::BondingCurve.from_bytes(bytes) == curve, 'bonding curve round-trip equality')

# ------------------------------------------------------------------
# 2. Nested defined types and u32-prefixed vectors.
# ------------------------------------------------------------------
fee_config = Pump::FeeConfig.new(
  bump: 254,
  admin: admin,
  flat_fees: Pump::Fees.new(lp_fee_bps: 30, protocol_fee_bps: 10, creator_fee_bps: 5),
  fee_tiers: [
    Pump::FeeTier.new(
      market_cap_lamports_threshold: 10**20, # exercises u128
      fees: Pump::Fees.new(lp_fee_bps: 100, protocol_fee_bps: 50, creator_fee_bps: 25)
    ),
    Pump::FeeTier.new(
      market_cap_lamports_threshold: 5,
      fees: Pump::Fees.new(lp_fee_bps: 1, protocol_fee_bps: 2, creator_fee_bps: 3)
    )
  ]
)
decoded = Pump::FeeConfig.from_bytes(fee_config.to_bytes)
assert(decoded == fee_config, 'fee config round-trip equality (nested structs, vec, u128)')
assert(decoded.fee_tiers[0].market_cap_lamports_threshold == 10**20, 'u128 round-trips')

# ------------------------------------------------------------------
# 3. Instruction with omitted 8-byte discriminator and string args.
# ------------------------------------------------------------------
ix = Pump.build_create(
  mint: creator,
  mint_authority: admin,
  bonding_curve: creator,
  associated_bonding_curve: creator,
  global: creator,
  mpl_token_metadata: admin,
  metadata: creator,
  user: creator,
  system_program: Pump::Pubkey.from_base58('11111111111111111111111111111111'),
  token_program: admin,
  associated_token_program: admin,
  rent: admin,
  event_authority: admin,
  program: Pump::PROGRAM_ID,
  name: 'My Token',
  symbol: 'MTK',
  uri: 'https://example.com/meta.json',
  creator: creator
)
assert(ix.data[0, 8] == Pump::CREATE_DISCRIMINATOR, 'create instruction data starts with the discriminator')
reader = Pump::Borsh::Reader.new(ix.data)
reader.read(8)
assert(reader.str == 'My Token', 'name is u32-prefixed')
assert(reader.str == 'MTK', 'symbol is u32-prefixed')
assert(reader.str == 'https://example.com/meta.json', 'uri is u32-prefixed')
assert(reader.pubkey == creator, 'creator pubkey trails the data')
assert(reader.eof?, 'no extra bytes')
assert(ix.accounts.length == 14, 'all 14 account metas present')
assert(ix.accounts[0].is_signer && ix.accounts[0].is_writable, 'mint is a writable signer')

# ------------------------------------------------------------------
# 4. Type alias module (tuple) and errors table.
# ------------------------------------------------------------------
alias_bytes = Pump::OptionBool.serialize(Pump::Borsh::Writer.new, [true]).to_s
assert(alias_bytes == "\x01".b, 'OptionBool tuple alias encodes a single bool')
assert(Pump::OptionBool.from_bytes("\x00".b) == [false], 'OptionBool decodes')

assert(Pump::Errors::NOT_AUTHORIZED == 6000, 'error code constant')
assert(Pump::Errors.message(6000) == 'The given account is not authorized to execute this instruction.',
       'error message lookup')
assert(Pump::Errors.message(123_456).nil?, 'unknown error code returns nil')

puts 'pump-fun smoke test: OK'
