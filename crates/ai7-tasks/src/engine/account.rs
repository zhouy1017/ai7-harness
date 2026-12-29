//! 确认只留在本机。整库恢复会把本社库的所有分区版本抬高（restore::apply::raise），
//! 包括只在书库修改的正文分区。由此即使地址与代号凑巧相同，旧确认也不能沿用。
use super::{
    Engine,
    book::{change, json},
};
use ai7_model::http::ConfirmedAddress;
use ai7_protocol::error::ServiceError;
use ai7_runtime::{gate::text_digest, guard::Through};
use ai7_store::unreadable;
use rusqlite::{Connection, OptionalExtension, params};

fn stamp(
    db: &Connection,
    line: &Through,
    address: &ConfirmedAddress,
) -> Result<Option<String>, ServiceError> {
    let found = db
        .query_row(
            "SELECT address,coalesce((SELECT version FROM partition_versions WHERE area='text'),0)
       FROM model_accounts WHERE id=?1 AND provider=?2 AND epoch=?3
       AND (site IS NULL OR site=?4) AND (pool IS NULL OR pool=?5)",
            params![
                line.route.account.to_string(),
                line.route.provider,
                line.credential,
                line.site,
                line.pool
            ],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(unreadable)?;
    let Some((saved, version)) = found else {
        return Ok(None);
    };
    if let Some(base) = saved {
        if ConfirmedAddress::confirm(&base).as_ref() != Ok(address) {
            return Ok(None);
        }
    } else if ai7_model::profile::find(&line.route.provider).is_none() {
        return Ok(None);
    }
    Ok(Some(
        text_digest(&json(&(
            &line.route.provider,
            line.credential,
            address,
            version,
        )))
        .to_string(),
    ))
}

fn key(line: &Through) -> String {
    format!("engine.confirm.{}", line.route.account)
}

impl Engine<'_> {
    /// 编辑核对过当前账号和接口地址后调用，确认时重读账号。库里只记摘要。
    pub fn confirm_address(
        &self,
        line: &Through,
        address: &ConfirmedAddress,
    ) -> Result<bool, ServiceError> {
        let line = line.clone();
        let address = address.clone();
        self.library.run(move |w| {
            let Some(value) = stamp(w, &line, &address)? else {
                return Ok(false);
            };
            Ok(change(
                w,
                "INSERT INTO settings(id,value,local) VALUES(?1,?2,1)
            ON CONFLICT(id) DO UPDATE SET value=excluded.value WHERE settings.local=1",
                [key(&line), value],
            )? == 1)
        })
    }

    pub(super) fn confirmed(
        &self,
        line: &Through,
        address: &ConfirmedAddress,
    ) -> Result<bool, ServiceError> {
        let db = self.library.read()?;
        let Some(value) = stamp(&db, line, address)? else {
            return Ok(false);
        };
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM settings WHERE id=?1 AND value=?2 AND local=1)",
            [key(line), value],
            |r| r.get(0),
        )
        .map_err(unreadable)
    }
}
