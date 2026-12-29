# AdventureWorksLT 2025

`AdventureWorksLT2025.ddl` is the PostgreSQL schema and seed script for the AdventureWorksLT 2025 sample database used by the `.sample` webbase (`dbo` and `SalesLT` schemas, custom domains, tables, constraints, views, and sample data).

## Provenance

1. Downloaded the official Microsoft SQL Server sample backup from [AdventureWorksLT2025.bak](https://github.com/Microsoft/sql-server-samples/releases/download/adventureworks/AdventureWorksLT2025.bak) ([Microsoft/sql-server-samples](https://github.com/Microsoft/sql-server-samples), MIT License).
2. Restored the backup into Microsoft SQL Server 2025 Express Edition using SQL Server Management Studio (SSMS).
3. Generated a complete SQL script (schema and data) from the restored database.
4. Converted the SQL Server script to PostgreSQL with Gemini to produce `AdventureWorksLT2025.ddl`.

## Deployment Usage

`AdventureWorksLT2025.ddl` is bundled and loaded automatically into the `adventureworkslt` PostgreSQL database by the Docker (`../entrypoint.sh`), native Linux (`../build-linux.sh`), and native Windows (`../build-windows.ps1`) deployments. Set `ADVENTUREWORKSLT_SQL` to override the seed script path.

See [Deployment — Sample database (AdventureWorksLT)](../README.md#sample-database-adventureworkslt) for automated deployment details and manual local setup instructions.
