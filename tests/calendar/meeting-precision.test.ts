import {describe,it,expect} from 'vitest';
import {modelFiles} from '../../src/main/meetings/pack';

describe('single meeting transcription pack',()=>{
  it('pins the streaming, second pass and Fast32 files in one manifest',()=>{
    const names=modelFiles.map(f=>f.name);
    expect(names).toContain('encoder-epoch-99-avg-1.int8.onnx');
    expect(names).toContain('encoder_adaptor.int8.onnx');
    expect(names).toContain('llm.int8.onnx');
    expect(names).toContain('embedding.int8.onnx');
    expect(names).toContain('Qwen3-0.6B/tokenizer.json');
    expect(names).toContain('Nemotron3Diarizer_fast32.mlmodelc/weights/weight.bin');
    expect(names.some(n=>n.includes('Diarizer_fast.'))).toBe(false);
    expect(new Set(names).size).toBe(names.length);
    for(const f of modelFiles){
      expect(f.sha).toMatch(/^[0-9a-f]{64}$/);
      expect(f.size).toBeGreaterThan(0);
      expect(f.url).toMatch(/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//);
      expect(f.url.endsWith('/'+f.name)).toBe(true);
    }
  });
});
