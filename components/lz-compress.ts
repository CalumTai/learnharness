/**
 * Local patch (marimo-notebooks): the compressor half of lz-string
 * (https://github.com/pieroxy/lz-string, MIT, Pieroxy), enough to build
 * marimo.app `#code/` links, which marimo decodes with lz-string's
 * decompressFromEncodedURIComponent. Kept in the URL hash, the notebook
 * source is never sent to marimo's server.
 */
const URI_SAFE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$";

export function compressToEncodedURIComponent(input: string): string {
	if (input == null) return "";
	return compress(input, 6, (a) => URI_SAFE.charAt(a));
}

function compress(uncompressed: string, bitsPerChar: number, getCharFromInt: (n: number) => string): string {
	const dictionary = new Map<string, number>();
	const toCreate = new Set<string>();
	let w = "";
	let enlargeIn = 2;
	let dictSize = 3;
	let numBits = 2;
	const data: string[] = [];
	let dataVal = 0;
	let dataPos = 0;

	const pushBit = (bit: number) => {
		dataVal = (dataVal << 1) | bit;
		if (dataPos === bitsPerChar - 1) { dataPos = 0; data.push(getCharFromInt(dataVal)); dataVal = 0; } else dataPos++;
	};
	const writeBits = (value: number, n: number) => { for (let i = 0; i < n; i++) { pushBit(value & 1); value >>= 1; } };
	const enlarge = () => { enlargeIn--; if (enlargeIn === 0) { enlargeIn = Math.pow(2, numBits); numBits++; } };
	const emit = (phrase: string) => {
		if (toCreate.has(phrase)) {
			const code = phrase.charCodeAt(0);
			if (code < 256) { writeBits(0, numBits); writeBits(code, 8); } else { writeBits(1, numBits); writeBits(code, 16); }
			enlarge();
			toCreate.delete(phrase);
		} else writeBits(dictionary.get(phrase)!, numBits);
		enlarge();
	};

	for (let ii = 0; ii < uncompressed.length; ii++) {
		const c = uncompressed.charAt(ii);
		if (!dictionary.has(c)) { dictionary.set(c, dictSize++); toCreate.add(c); }
		const wc = w + c;
		if (dictionary.has(wc)) w = wc;
		else {
			emit(w);
			dictionary.set(wc, dictSize++);
			w = c;
		}
	}
	if (w !== "") emit(w);
	writeBits(2, numBits); // end of stream
	for (;;) { // flush the last char
		dataVal <<= 1;
		if (dataPos === bitsPerChar - 1) { data.push(getCharFromInt(dataVal)); break; } else dataPos++;
	}
	return data.join("");
}
