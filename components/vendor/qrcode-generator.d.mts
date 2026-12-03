// Types for the vendored QR Code Generator (qrcode-generator 2.0.4,
// Copyright (c) 2009 Kazuhiko Arase, MIT license). LOCAL PATCH (phone-mode):
// only the calls the phone-mode QR uses.
export interface QRCode {
	addData(data: string, mode?: "Numeric" | "Alphanumeric" | "Byte" | "Kanji"): void;
	make(): void;
	getModuleCount(): number;
	isDark(row: number, col: number): boolean;
}
declare function qrcode(typeNumber: number, errorCorrectionLevel: "L" | "M" | "Q" | "H"): QRCode;
export default qrcode;
