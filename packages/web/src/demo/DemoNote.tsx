/** One line above every page of the public demo. */
export function DemoNote() {
  return (
    <p className="mb-5 flex flex-wrap gap-x-3 gap-y-1 border-b border-line pb-2.5 text-[12.5px] text-muted">
      <span>A demo: the people, hotels and prices are made up. Changes last until you reload.</span>
      <span className="flex gap-x-3">
        <a className="tap text-accent hover:underline" href="https://github.com/daniel-beachy/travel-hub">
          The code
        </a>
        <a className="tap text-accent hover:underline" href="https://daniel-beachy.github.io/">
          More projects
        </a>
      </span>
    </p>
  );
}
