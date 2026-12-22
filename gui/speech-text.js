"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.cleanForSpeech = cleanForSpeech;
exports.chunkForSpeech = chunkForSpeech;
exports.streamChunks = streamChunks;
exports.sentenceChunks = sentenceChunks;
const MAX_CHUNK = 250;
/** Turns Markdown into something worth hearing. */
function cleanForSpeech(text, skipCode) {
    let value = text.replace(/\r\n/g, "\n");
    if (skipCode) {
        value = value.replace(/```[\s\S]*?```/g, " ");
    }
    else {
        value = value.replace(/```[^\n]*\n([\s\S]*?)```/g, "$1");
    }
    value = value.replace(/`([^`]+)`/g, "$1");
    value = value.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
    value = value.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    value = value.replace(/^\s*#{1,6}\s+/gm, "");
    value = value.replace(/^\s*>\s?/gm, "");
    value = value.replace(/^\s*[-*+]\s+/gm, "");
    value = value.replace(/^\s*\d+\.\s+/gm, "");
    value = value.replace(/(\*\*|__)(.*?)\1/g, "$2");
    value = value.replace(/(\*|_)(.*?)\1/g, "$2");
    value = value.replace(/^\s*\|.*\|\s*$/gm, " ");
    value = value.replace(/\n{2,}/g, ". ");
    value = value.replace(/\n/g, " ");
    value = value.replace(/\s+/g, " ");
    value = value.replace(/\s+([.,;:!?])/g, "$1");
    value = value.replace(/([.,;:!?]){2,}/g, "$1");
    return value.trim();
}
/** Splits at sentence boundaries, then at word boundaries for long sentences. */
function chunkForSpeech(text, max = MAX_CHUNK) {
    const trimmed = text.trim();
    if (!trimmed)
        return [];
    const sentences = trimmed.split(/(?<=[.!?…])\s+/);
    const chunks = [];
    let current = "";
    const pushWords = (sentence) => {
        let part = "";
        for (const word of sentence.split(/\s+/)) {
            if (!word)
                continue;
            if (part && part.length + 1 + word.length > max) {
                chunks.push(part);
                part = word;
            }
            else {
                part = part ? `${part} ${word}` : word;
            }
        }
        return part;
    };
    for (const sentence of sentences) {
        if (sentence.length > max) {
            if (current) {
                chunks.push(current);
                current = "";
            }
            current = pushWords(sentence);
            continue;
        }
        if (current && current.length + 1 + sentence.length > max) {
            chunks.push(current);
            current = sentence;
        }
        else {
            current = current ? `${current} ${sentence}` : sentence;
        }
    }
    if (current)
        chunks.push(current);
    return chunks;
}
/**
 * Splits text for low-latency read-aloud: a short first chunk starts speaking
 * quickly, then the rest is grouped into larger chunks that can be prefetched.
 */
function streamChunks(text, firstMax = 180, restMax = 900) {
    const trimmed = String(text || "").trim();
    if (!trimmed)
        return [];
    const first = chunkForSpeech(trimmed, firstMax)[0] || "";
    if (!first)
        return [];
    const rest = trimmed.slice(first.length).trim();
    return rest ? [first, ...chunkForSpeech(rest, restMax)] : [first];
}

/**
 * Splits text into stable sentence-sized blocks (splitting very long sentences
 * at word boundaries) so background prefetch and word clicks share cache keys.
 */
function sentenceChunks(text, max = 320) {
    const trimmed = String(text || "").trim();
    if (!trimmed)
        return [];
    const sentences = trimmed.split(/(?<=[.!?…])\s+/);
    const chunks = [];
    for (const sentence of sentences) {
        const value = sentence.trim();
        if (!value)
            continue;
        if (value.length <= max) {
            chunks.push(value);
            continue;
        }
        let part = "";
        for (const word of value.split(/\s+/)) {
            if (!word)
                continue;
            if (part && part.length + 1 + word.length > max) {
                chunks.push(part);
                part = word;
            }
            else {
                part = part ? `${part} ${word}` : word;
            }
        }
        if (part)
            chunks.push(part);
    }
    return chunks;
}
