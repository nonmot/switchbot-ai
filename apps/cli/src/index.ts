import { getFoundationStatus } from '@switchbot-ai/core';

// P1 compatibility entry point. No credentials, network, or device commands.
console.log(JSON.stringify(getFoundationStatus()));
