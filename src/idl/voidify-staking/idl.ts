export const IDL = {
  address: "",
  metadata: {
    name: "voidifyStaking",
    version: "3.0.0",
    spec: "0.1.0",
  },
  instructions: [],
  accounts: [
    {
      name: "stakingEventCounter",
      discriminator: [38, 163, 148, 68, 26, 245, 135, 221],
    },
  ],
  events: [
    {
      name: "delegatedEvent",
      discriminator: [99, 225, 177, 155, 180, 41, 12, 20],
    },
    {
      name: "rewardsClaimedEvent",
      discriminator: [22, 1, 42, 183, 250, 8, 157, 146],
    },
    {
      name: "stakedEvent",
      discriminator: [81, 221, 186, 176, 240, 160, 193, 69],
    },
    {
      name: "tokensLockedEvent",
      discriminator: [38, 108, 105, 31, 112, 12, 58, 244],
    },
    {
      name: "undelegatedEvent",
      discriminator: [149, 48, 148, 83, 5, 184, 77, 44],
    },
    {
      name: "unstakedEvent",
      discriminator: [186, 174, 247, 231, 242, 159, 68, 128],
    },
  ],
  types: [
    {
      name: "delegatedEvent",
      type: {
        kind: "struct",
        fields: [
          { name: "delegator", type: "pubkey" },
          { name: "delegate", type: "pubkey" },
          { name: "timestamp", type: "i64" },
          { name: "index", type: "u64" },
        ],
      },
    },
    {
      name: "rewardsClaimedEvent",
      type: {
        kind: "struct",
        fields: [
          { name: "user", type: "pubkey" },
          { name: "amount", type: "u64" },
          { name: "timestamp", type: "i64" },
          { name: "index", type: "u64" },
        ],
      },
    },
    {
      name: "stakedEvent",
      type: {
        kind: "struct",
        fields: [
          { name: "user", type: "pubkey" },
          { name: "amount", type: "u64" },
          { name: "totalStaked", type: "u64" },
          { name: "timestamp", type: "i64" },
          { name: "index", type: "u64" },
        ],
      },
    },
    {
      name: "stakingEventCounter",
      type: {
        kind: "struct",
        fields: [
          { name: "count", type: "u64" },
          { name: "bump", type: "u8" },
        ],
      },
    },
    {
      name: "tokensLockedEvent",
      type: {
        kind: "struct",
        fields: [
          { name: "user", type: "pubkey" },
          { name: "requestedLockUntil", type: "i64" },
          { name: "canUnstakeAfter", type: "i64" },
          { name: "timestamp", type: "i64" },
          { name: "index", type: "u64" },
        ],
      },
    },
    {
      name: "undelegatedEvent",
      type: {
        kind: "struct",
        fields: [
          { name: "delegator", type: "pubkey" },
          { name: "delegate", type: "pubkey" },
          { name: "timestamp", type: "i64" },
          { name: "index", type: "u64" },
        ],
      },
    },
    {
      name: "unstakedEvent",
      type: {
        kind: "struct",
        fields: [
          { name: "user", type: "pubkey" },
          { name: "amount", type: "u64" },
          { name: "totalStaked", type: "u64" },
          { name: "timestamp", type: "i64" },
          { name: "index", type: "u64" },
        ],
      },
    },
  ],
} as const;

type DeepMutable<T> = {
  -readonly [Key in keyof T]: T[Key] extends object
    ? DeepMutable<T[Key]>
    : T[Key];
};

export type VoidifyStaking = DeepMutable<typeof IDL>;
