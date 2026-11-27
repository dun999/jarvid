import {
  getHyperliquidState,
  signAndPlaceHlTestnetOrder,
  transferSpotToPerp,
} from '../server/hyperliquid';

async function main() {
  console.log('Checking Hyperliquid Testnet wallet status...');
  const state = await getHyperliquidState();
  console.log(`Trader Address : ${state.traderAddress}`);
  console.log(`Router Vault   : ${state.routerAddress}`);
  console.log(`On-Chain Funded: ${state.isFundedOnChain ? 'YES' : 'NO (waiting for faucet USDC)'}`);
  console.log(`USDC Balance   : $${state.usdcBalance.toFixed(2)}`);
  console.log(`Live ETH Mid   : $${state.ethMidPx.toFixed(2)} | Live BTC Mid: $${state.btcMidPx.toFixed(2)}`);

  if (!state.isFundedOnChain) {
    console.log(
      `\nTip: Send Hyperliquid Testnet USDC to ${state.traderAddress}, then re-run 'bun run setup:hl' to open a real on-chain ETH-PERP position.`
    );
    return;
  }

  const pk = process.env.HL_TRADER_PRIVATE_KEY as `0x${string}` | undefined;
  if (!pk) {
    console.log('No HL_TRADER_PRIVATE_KEY found in .env.');
    return;
  }

  // Ensure Spot USDC is moved to Perp margin so both perp orders and usdSend work on-chain
  const spotRes = await fetch('https://api.hyperliquid-testnet.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'spotClearinghouseState', user: state.traderAddress }),
  }).then((r) => r.json() as Promise<any>);

  const spotUsdcRow = Array.isArray(spotRes?.balances)
    ? spotRes.balances.find((b: any) => b.coin === 'USDC')
    : null;
  const spotAvail = Math.max(
    0,
    (parseFloat(spotUsdcRow?.total ?? '0') || 0) - (parseFloat(spotUsdcRow?.hold ?? '0') || 0)
  );

  if (spotAvail >= 5) {
    console.log(`\nMoving $${spotAvail.toFixed(2)} Spot USDC -> Perp margin via usdClassTransfer...`);
    const xfer = await transferSpotToPerp({
      privateKey: pk,
      amountUsd: Math.floor(spotAvail * 100) / 100,
      toPerp: true,
    });
    console.log('usdClassTransfer result:', JSON.stringify(xfer));
  }

  const refreshed = await getHyperliquidState();
  const realPositions = refreshed.positions.filter((p) => !p.isSimulatedFallback);
  if (realPositions.length > 0) {
    console.log(`\nAlready have ${realPositions.length} open on-chain perp position(s):`);
    for (const p of realPositions) {
      console.log(` - ${p.coin} ${p.side} ${p.sizeCoins} @ $${p.entryPx} (PnL: $${p.unrealizedPnl})`);
    }
    return;
  }

  // Fetch meta to get ETH asset index
  const metaRes = await fetch('https://api.hyperliquid-testnet.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'meta' }),
  });
  const meta = (await metaRes.json()) as { universe: Array<{ name: string; szDecimals: number }> };
  const ethIdx = meta.universe.findIndex((u) => u.name === 'ETH');
  if (ethIdx < 0) {
    console.log('ETH universe index not found on testnet.');
    return;
  }

  // Aggressive IOC limit 1% above mid to fill immediately (min notional >= $10 -> 0.01 ETH ~ $17)
  const limitPx = (state.ethMidPx * 1.01).toFixed(1);
  console.log(`\nOpening demo ETH-PERP LONG (0.01 ETH, limit $${limitPx}) on Hyperliquid Testnet...`);
  const orderResp = await signAndPlaceHlTestnetOrder({
    privateKey: pk,
    assetIndex: ethIdx,
    isBuy: true,
    limitPx,
    sz: '0.01',
  });
  console.log('Order response:', JSON.stringify(orderResp, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
