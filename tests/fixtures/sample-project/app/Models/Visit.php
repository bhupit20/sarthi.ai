<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Visit extends Model
{
    protected $table = 'field_visits';

    public function fieldManager()
    {
        return $this->belongsTo(User::class);
    }
}
