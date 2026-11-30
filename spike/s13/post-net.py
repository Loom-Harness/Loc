import re,sys
d=sys.argv[1]
p=d+'/Host/Program.cs'; s=open(p).read()
s=s.replace('''builder.Services.AddDbContext<AppDbContext>(opts =>
    opts.UseNpgsql(builder.Configuration.GetConnectionString("Default")));''','''builder.Services.AddSingleton(Npgsql.NpgsqlDataSource.Create(builder.Configuration.GetConnectionString("Default")!));
builder.Services.AddScoped<Api.Platform.StorageSession>();
builder.Services.AddProductsModule();
builder.Services.AddOrdersModule();
builder.Services.AddCustomersModule();''')
s=re.sub(r'builder\.Services\.AddScoped<Api\.\w+\.Domain\.I\w+Repository, [^\n]*\n','',s)
s=s.replace('''builder.Services.AddScoped<Api.Kernel.IUnitOfWork, Api.Platform.EfUnitOfWork>();
builder.Services.AddScoped(typeof(Api.Kernel.IWorkflowEventStore<>), typeof(Api.Platform.EfWorkflowEventStore<>));
builder.Services.AddScoped(typeof(Api.Kernel.ISagaStateStore<>), typeof(Api.Platform.EfSagaStateStore<>));
builder.Services.AddScoped(typeof(Api.Kernel.IReadModelStore<>), typeof(Api.Platform.EfReadModelStore<>));
''','// (EfUnitOfWork & co.: need a per-context binding — see report)\n')
s=s.replace("using Api.Platform;","using Api.Platform;\nusing Api.Products;\nusing Api.Orders;\nusing Api.Customers;\nusing Api.Products.Db;\nusing Api.Orders.Db;\nusing Api.Customers.Db;",1)
s=s.replace("    var db = migrationScope.ServiceProvider.GetRequiredService<AppDbContext>();",
"""  foreach (var db in new Microsoft.EntityFrameworkCore.DbContext[] {
      migrationScope.ServiceProvider.GetRequiredService<ProductsDbContext>(),
      migrationScope.ServiceProvider.GetRequiredService<OrdersDbContext>(),
      migrationScope.ServiceProvider.GetRequiredService<CustomersDbContext>() })
  {""")
i=s.index("// Catalog server-lifecycle events.")
j=s.rindex("}\n",0,i)
s=s[:j]+"}\n}\n"+s[j+2:]
s=s.replace("AppDbContext db, IServiceProvider sp","StorageSession session, IServiceProvider sp").replace("var conn = db.Database.GetDbConnection();","var conn = session.Connection;")
s=s.replace('app.MapGet("/ready", async (AppDbContext db,','app.MapGet("/ready", async (StorageSession session,').replace("var ok = await db.Database.CanConnectAsync(cancellationToken);","var ok = true; await session.Connection.OpenAsync(cancellationToken); await session.Connection.CloseAsync();")
open(p,'w').write(s)
p=d+'/Platform/Db/PersistencePorts.cs'; s=open(p).read()
s=s.replace("AppDbContext","Microsoft.EntityFrameworkCore.DbContext"); open(p,'w').write(s)
