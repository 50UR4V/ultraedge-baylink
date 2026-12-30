// The radios this page updates: the UltraEdge bootloader's first release (docs/prds/PRD-staged-firmware-update.md §3).
// All are STM32F429 with 2 MB of flash. Key = the name inside the firmware image. Keep in step with RADIOS in
// scripts/radio-flasher-stage.py (test/radios.test.mjs checks it).
const F429 = 2 * 1024 * 1024;
export const SUPPORTED = {
  tx16s: { name: 'RadioMaster TX16S', flashSize: F429 },
  x10: { name: 'FrSky X10', flashSize: F429 },
  x10express: { name: 'FrSky X10 Express', flashSize: F429 },
  x12s: { name: 'FrSky X12S', flashSize: F429 },
  t15: { name: 'Jumper T15', flashSize: F429 },
  t16: { name: 'Jumper T16', flashSize: F429 },
  t18: { name: 'Jumper T18', flashSize: F429 },
  f16: { name: 'Fatfish F16', flashSize: F429 },
  v16: { name: 'HelloRadioSky V16', flashSize: F429 },
  pl18u: { name: 'FlySky PL18U', flashSize: F429 },
  nb4p: { name: 'FlySky NB4+', flashSize: F429 },
};
