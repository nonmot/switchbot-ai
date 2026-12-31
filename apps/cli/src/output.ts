import type { PublicEnvelope, PublicErrorCode } from '@switchbot-ai/contracts';

function errorExit(code: PublicErrorCode): number {
  if (code === 'invalid_input' || code === 'configuration_error') return 2;
  if (
    code === 'access_denied' ||
    code === 'unknown_device' ||
    code === 'unsupported_operation'
  )
    return 3;
  return 4;
}
export function exitCodeFor(envelope: PublicEnvelope): number {
  if (!envelope.ok) return errorExit(envelope.error.code);
  const result = envelope.result;
  if ('devices' in result) return result.unavailable.length ? 4 : 0;
  if (!('status' in result) || result.status === 'accepted') return 0;
  if (result.status === 'unknown') return 5;
  if (result.status === 'rejected') return 4;
  return errorExit(result.reason);
}

export function formatHuman(envelope: PublicEnvelope): string {
  if (!envelope.ok) return `Request failed: ${envelope.error.code}.`;
  const result = envelope.result;
  if ('devices' in result) {
    return (
      [
        ...result.devices.map(
          (device) =>
            `${device.alias} (${device.kind}): readable=${device.readable.join(',') || 'none'}; actions=${device.actions.join(',') || 'none'}`,
        ),
        ...result.unavailable.map(
          (device) => `${device.alias}: unavailable (${device.reason})`,
        ),
      ].join('\n') || 'No configured devices available.'
    );
  }
  if ('discoveredDevices' in result)
    return (
      result.discoveredDevices
        .map(
          (device) =>
            `${device.device ?? '(unavailable)'} (${device.source}, ${JSON.stringify(device.model)})${device.name === undefined ? '' : ` ${JSON.stringify(device.name)}`}: ${device.capabilities.join(', ') || device.availability}${device.buttons ? ` (buttons: ${device.buttons.map(({ label, reference }) => `${label}=${reference}`).join(', ')})` : ''}`,
        )
        .join('\n') || 'No devices found.'
    );
  if ('power' in result)
    return `${result.device}: API reports power ${result.power}.`;
  if ('temperature' in result)
    return `${result.device}: ${result.temperature.value} °C, ${result.humidity.value}% humidity. Retrieved ${result.retrievedAt}; observation time unknown.`;
  if ('lightLevel' in result)
    return `${result.device}: ambient light level ${result.lightLevel}/20.`;
  if ('openPercent' in result)
    return `${result.device}: ${result.openPercent}% open, battery level ${result.battery}/100.`;
  const request =
    result.action === 'set_curtain_position'
      ? ` (requested ${result.requestedOpenPercent}% open)`
      : 'requestedPower' in result
        ? ` (requested ${result.requestedPower})`
        : 'requestedDirection' in result
          ? ` (requested ${result.requestedDirection})`
          : 'requestedChannel' in result
            ? ` (requested channel ${result.requestedChannel})`
            : '';
  const prefix = `${result.device} ${result.action}${request}: `;
  if (result.status === 'accepted')
    return `${prefix}API accepted; actual state unverified.`;
  if (result.status === 'unknown')
    return `${prefix}API acceptance could not be confirmed; device may have acted; check physically before issuing another command.`;
  if (result.status === 'rejected')
    return `${prefix}API rejected request (${result.reason}); actual state unknown.`;
  return `${prefix}not attempted (${result.reason}).`;
}
