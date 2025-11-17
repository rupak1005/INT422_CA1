import { motion } from "framer-motion";

type AssistantState = "idle" | "listening" | "processing" | "speaking";

interface WaveAnimationProps {
  state: AssistantState;
}

const WaveAnimation = ({ state }: WaveAnimationProps) => {
  const numberOfBars = 60;
  
  const getAnimationProps = () => {
    switch (state) {
      case "listening":
        return {
          duration: 0.5,
          amplitude: 80,
          color: "hsl(var(--primary))",
        };
      case "processing":
        return {
          duration: 1.2,
          amplitude: 50,
          color: "hsl(var(--accent))",
        };
      case "speaking":
        return {
          duration: 0.3,
          amplitude: 100,
          color: "hsl(var(--secondary))",
        };
      default:
        return {
          duration: 1,
          amplitude: 20,
          color: "hsl(var(--muted))",
        };
    }
  };

  const { duration, amplitude, color } = getAnimationProps();

  return (
    <div className="flex items-center justify-center gap-1 h-full w-full max-w-2xl px-8">
      {[...Array(numberOfBars)].map((_, i) => {
        const delay = (i / numberOfBars) * 0.5;
        const randomAmplitude = amplitude + Math.random() * 60;
        
        return (
          <motion.div
            key={i}
            className="flex-1 rounded-full min-w-[2px]"
            style={{
              background: color,
              originY: 0.5,
            }}
            animate={{
              height: [
                20,
                randomAmplitude,
                20,
              ],
              opacity: [0.4, 1, 0.4],
            }}
            transition={{
              duration: duration,
              repeat: Infinity,
              delay: delay,
              ease: "easeInOut",
            }}
          />
        );
      })}
    </div>
  );
};

export default WaveAnimation;

