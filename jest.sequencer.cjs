const Sequencer = require('@jest/test-sequencer').default;

const PART1_SUFFIX = 'offline-direct-70-scenarios-part1-e2e.test.ts';
const PART2_SUFFIX = 'offline-direct-70-scenarios-part2-e2e.test.ts';

class BalancedShardSequencer extends Sequencer {
  shard(tests, options) {
    if (!options || options.shardCount !== 3) {
      return super.shard(tests, options);
    }

    const part1Tests = [];
    const part2Tests = [];
    const remainingTests = [];

    for (const test of tests) {
      const normalized = String(test.path || '').replace(/\\/g, '/');
      if (normalized.endsWith(PART1_SUFFIX)) {
        part1Tests.push(test);
      } else if (normalized.endsWith(PART2_SUFFIX)) {
        part2Tests.push(test);
      } else {
        remainingTests.push(test);
      }
    }

    const shardedRemaining = super.shard(remainingTests, options);
    if (options.shardIndex === 1) {
      return [...shardedRemaining, ...part1Tests];
    }
    if (options.shardIndex === 2) {
      return [...shardedRemaining, ...part2Tests];
    }
    return shardedRemaining;
  }
}

module.exports = BalancedShardSequencer;
