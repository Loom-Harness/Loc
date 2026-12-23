/** Thrown when an emitted module names something nothing in it declares or
 *  imports: the project would not compile.  A valid model reaches this only
 *  through a defect in an emitter, so the message says so and gives what a
 *  report needs. */
export class UndeclaredNameError extends Error {
  constructor(
    /** The emitted file, relative to the output directory once `under` adds
     *  the deployable's folder. */
    readonly file: string,
    readonly symbol: string,
    /** The name in the model the symbol stands for, when it stands for one. */
    readonly construct: string | undefined,
  ) {
    const from = construct === undefined ? "" : `, which comes from '${construct}' in your model`;
    super(
      `the generated file ${file} uses '${symbol}'${from}, but nothing declares it, so the project would not compile. ` +
        "Nothing was written. This is a defect in Loom, not in your model: please report it with this message and the model.",
    );
    this.name = "UndeclaredNameError";
  }

  /** The same defect with `file` placed under `folder`. */
  under(folder: string): UndeclaredNameError {
    return new UndeclaredNameError(`${folder}/${this.file}`, this.symbol, this.construct);
  }
}
