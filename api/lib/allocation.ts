import { apportionLargestRemainder } from './money'

export interface AllocationRecipient {
  id: string
  weight: number
}

export interface AllocationResult {
  pool_piastres: number
  total_weight: number
  unallocated_piastres: number
  shares: Array<{ id: string; weight: number; share_piastres: number }>
}

/**
 * Splits one integer pool by largest remainder so the shares sum exactly to the
 * pool (§7.4). Zero total weight leaves the pool unallocated — never divided by zero.
 */
export function allocatePool(
  poolPiastres: number,
  recipients: readonly AllocationRecipient[],
): AllocationResult {
  const weights = recipients.map((recipient) => Math.max(0, Math.trunc(recipient.weight)))
  const { shares, unallocated } = apportionLargestRemainder(poolPiastres, weights)
  return {
    pool_piastres: poolPiastres,
    total_weight: weights.reduce((sum, weight) => sum + weight, 0),
    unallocated_piastres: unallocated,
    shares: recipients.map((recipient, index) => ({
      id: recipient.id,
      weight: weights[index] ?? 0,
      share_piastres: shares[index] ?? 0,
    })),
  }
}
