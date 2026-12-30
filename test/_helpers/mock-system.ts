import { platformSource } from "../fixtures/corpus/backends.js";
// The smallest scaffolded model with its backend on a chosen platform: the
// `ddd new --template crud` shape, a `node` backend swapped for `mock`.

/** The `ddd new --template crud` model with its backend on `platform`. */
export const mockSystem = (platform = "mock"): string => `
system Demo {
  subdomain Core {
    context Projects has handlers, pagedHandler(of: TasksInProject) {
      aggregate Project is optimisticallyConcurrent has crud {
        name: string
        invariant name.length > 0
        derived display: string = name
      }
      aggregate Task is optimisticallyConcurrent has crud {
        title: string
        done: bool
        project: Project id
      }
      criterion InProject(p: Project id) of Task = project == p
      retrieval TasksInProject(p: Project id) of Task {
        where InProject(p)
        sort: [title asc]
      }
    }
  }
  api TasksApi has routes(of: Core), pagedRoute(of: TasksInProject) { }
  ui WebApp has pages(of: [TasksApi]), home { }
  storage primary { type: postgres }
  resource appState { for: Projects, kind: state, use: primary }
  deployable api {
    platform: ${platformSource(platform)},
    contexts: [Projects],
    dataSources: [appState],
    serves: TasksApi,
    port: 3000
  }
  deployable webApp { platform: web, targets: api, ui: WebApp { TasksApi: api }, port: 3001, design: shadcn }
}
language Domain {
  term Project { plural: Projects }
  term Task { plural: Tasks }
}`;
