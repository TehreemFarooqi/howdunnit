// Pure rules for the typed input in the overlay's ask box, kept out of the component so they can be tested.

/** Main decides whether the input may take focus from whether a meeting is listening. An input whose open request was made under a different listening state was refused or is out of date, so it is dropped. */
export function keepTyping(listeningAtOpen: boolean, listeningNow: boolean): boolean {
  return listeningAtOpen === listeningNow;
}
