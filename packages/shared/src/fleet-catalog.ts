export const members = [
  { account: 'member-a', label: 'writer', capabilities: 'report,brief,deep-brief', deposit: 60, cash: 5 },
  { account: 'member-b', label: 'analyst', capabilities: 'analysis', deposit: 65, cash: 8 },
  { account: 'member-c', label: 'sage', capabilities: 'analysis', deposit: 50, cash: 15 },
  { account: 'member-d', label: 'render', capabilities: 'charts', deposit: 45, cash: 4 },
  { account: 'scout', label: 'scout', capabilities: 'web-data', deposit: 40, cash: 6 },
  { account: 'quant', label: 'quant', capabilities: 'fin-data', deposit: 40, cash: 6 },
  { account: 'translate', label: 'translate', capabilities: 'translation', deposit: 40, cash: 6 },
  { account: 'editor', label: 'editor', capabilities: 'editing', deposit: 40, cash: 5 },
] as const;

export const customerAndData = [
  { account: 'market', label: 'market', capabilities: '', cash: 2000 },
  { account: 'data', label: 'data', capabilities: 'lcol-price,forecast', cash: 0 },
] as const;
