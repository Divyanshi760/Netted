export const NETTED_EIP712_NAME = 'Netted';
export const NETTED_EIP712_VERSION = '1';
export const IOU_AUTH_TYPEHASH = '0xec4277035b9641d8af7c3f81cf7ab0dcea28f9727786715d59c8bc0cae40d510';
export const IOU_AUTH_TYPES = {
  IOUAuth: [
    { name: 'debtor', type: 'address' },
    { name: 'creditor', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'dueAt', type: 'uint64' },
    { name: 'refHash', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const;
