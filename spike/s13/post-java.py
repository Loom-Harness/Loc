import sys
d=sys.argv[1]
p=d+'/src/main/java/com/loom/api/platform/MigrationCatalogConfig.java'; s=open(p).read()
a=s.index("    @Bean\n    FlywayConfigurationCustomizer"); b=s.index("    /** Every link of the chain")
new='''    /** One Flyway per context chain: its own schema and its own history table. */
    @Bean
    org.springframework.beans.factory.InitializingBean contextMigrations(javax.sql.DataSource ds) {
        return () -> {
            for (String ctx : java.util.List.of("products", "orders", "customers")) {
                var flyway = org.flywaydb.core.Flyway.configure()
                    .dataSource(ds)
                    .schemas(ctx).defaultSchema(ctx).table("flyway_schema_history").createSchemas(true)
                    .locations("classpath:db/migration/" + ctx)
                    .callbacks(new MigrationCatalogCallback())
                    .load();
                try {
                    flyway.migrate();
                } catch (FlywayException e) {
                    CatalogLog.event("migration_failed", "error", "error", causeChain(e));
                    throw e;
                }
            }
        };
    }

'''
s=s[:a]+new+s[b:]
open(p,'w').write(s)
p=d+'/src/main/resources/application.yml'; s=open(p).read()
s=s.replace("  flyway:\n    postgresql:\n      transactional-lock: false","  flyway:\n    enabled: false")
open(p,'w').write(s)
