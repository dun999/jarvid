import React, { useState } from 'react';
import { Mic } from 'lucide-react';
import { useJarvidStore } from '../store/jarvidStore';

/**
 * Completely lineless voice & command input placed quietly beneath the sliding carousel.
 * Zero borders, zero underlines, zero focus lines — pure floating mic + open text field.
 */
export const VoiceCommandBar: React.FC = () => {
  const isListening = useJarvidStore((s) => s.isListening);
  const isTranscribing = useJarvidStore((s) => s.isTranscribing);
  const micLevel = useJarvidStore((s) => s.micLevel);
  const lastTranscript = useJarvidStore((s) => s.lastTranscript);
  const toggleListening = useJarvidStore((s) => s.toggleListening);
  const runVoiceCommand = useJarvidStore((s) => s.runVoiceCommand);

  const [inputValue, setInputValue] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputValue.trim()) return;
    void runVoiceCommand(inputValue, 'command');
    setInputValue('');
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="mx-auto flex max-w-md items-center justify-center gap-3 px-4 py-1"
    >
      <button
        type="button"
        onClick={() => void toggleListening()}
        title={isListening ? 'Stop G2 mic' : 'Speak to Even G2'}
        className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors cursor-pointer ${
          isListening
            ? 'bg-[#141413] text-white'
            : 'bg-[#ECE9E1] text-[#141413] hover:bg-[#E2DFD5]'
        }`}
      >
        <Mic className="h-4 w-4" />
        {isListening && (
          <span
            className="pointer-events-none absolute inset-0 rounded-full bg-[#141413]"
            style={{
              transform: `scale(${1.22 + micLevel * 0.4})`,
              opacity: 0.2,
              transition: 'transform 90ms ease-out',
            }}
          />
        )}
      </button>

      <input
        type="text"
        value={inputValue}
        onChange={(e) => setInputValue(e.target.value)}
        placeholder={
          isTranscribing
            ? 'Thinking…'
            : isListening
              ? 'Listening on Even G2…'
              : lastTranscript
                ? `"${lastTranscript}"`
                : 'Say hello, route $10, or check live odds…'
        }
        className="w-full border-0 bg-transparent text-sm text-[#141413] placeholder:text-[#8E8B82] outline-none ring-0 focus:border-0 focus:outline-none focus:ring-0"
      />
    </form>
  );
};
